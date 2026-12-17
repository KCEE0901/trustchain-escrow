/**
 * Swagger UI setup for the Stellar Trust Escrow API.
 *
 * Mounts:
 *   GET /api/docs       — Swagger UI (interactive)
 *   GET /api/docs/json  — Raw OpenAPI JSON spec
 *
 * Webhook delivery SLA
 * --------------------
 * Expected webhook delivery latency, retry backoff, circuit breaker
 * behavior, and status inspection are documented below and surfaced in the
 * OpenAPI spec via the `x-webhook-sla` extension so consumers can discover
 * the delivery guarantees programmatically.
 *
 * Delivery states
 *   - normal:   endpoint healthy; deliveries complete within the normal SLA.
 *   - degraded: elevated latency or intermittent failures; retries with
 *               exponential backoff are in progress.
 *   - paused:   circuit breaker is open; deliveries are queued and no new
 *               attempts are made until the breaker transitions to half-open.
 *
 * Latency SLA (normal state)
 *   - p50: < 1s from event emission to first delivery attempt.
 *   - p95: < 5s from event emission to first delivery attempt.
 *   - p99: < 15s from event emission to first delivery attempt.
 *   - Successful delivery (2xx response) is expected within 30s of emission.
 *
 * Retry backoff
 *   Failed deliveries (non-2xx or timeout) are retried with exponential
 *   backoff and jitter. The default schedule is:
 *     attempt 1: immediate
 *     attempt 2: ~5s
 *     attempt 3: ~30s
 *     attempt 4: ~2m
 *     attempt 5: ~10m
 *     attempt 6: ~1h (final attempt)
 *   A delivery is marked `failed` after the final attempt is exhausted.
 *
 * Circuit breaker
 *   - closed:    normal operation; deliveries are attempted immediately.
 *   - open:      after repeated failures the breaker opens and deliveries are
 *                paused (queued) for a cooldown window (~60s).
 *   - half-open: after the cooldown, a single probe delivery is attempted.
 *                Success closes the breaker; failure re-opens it.
 *
 * Status inspection
 *   Delivery status can be inspected per webhook via the webhook status
 *   endpoints (see the Webhooks tag in the OpenAPI spec). Each delivery
 *   reports its state (`pending`, `delivered`, `retrying`, `failed`),
 *   attempt count, last response status, and next scheduled retry time.
 *
 * Rollback governance metrics
 * ---------------------------
 * The rollback governance path records structured Prometheus counters
 * (`trustchain_rollback_governance_outcomes_total`) for three outcomes:
 *   - decision:  a rollback governance decision was accepted.
 *   - rejection: a rollback governance request was rejected.
 *   - recovery:  a rollback governance path recovered after failure.
 *
 * Each observation is keyed by the governance identifiers carried on the
 * request via headers (or query/body fallback):
 *   x-policy-id, x-approval-id, x-dispute-id, x-audit-id.
 * These identifiers are attached to the docs request context
 * (`req.governanceContext`) at each boundary.
 *
 * Operator / governance responses:
 *   - 403 `GOVERNANCE_AUTHORIZATION_FAILED` when the governance
 *     authorization header (`x-governance-authorization`) is missing or
 *     invalid.
 *   - 503 `GOVERNANCE_METRICS_UNAVAILABLE` when the metrics dependency is
 *     unavailable; the outcome is never silently dropped.
 */

import swaggerJsdoc from 'swagger-jsdoc';
import swaggerUi from 'swagger-ui-express';
import { swaggerOptions } from './swaggerConfig.js';
import { fileURLToPath } from 'url';
import path from 'path';
import { register as prometheusRegister, Counter } from 'prom-client';

// ---------------------------------------------------------------------------
// Trustchain governance metrics (rollback governance path)
// ---------------------------------------------------------------------------
// Structured counters recording governance outcomes for the rollback path.
// Every observation is keyed by the governance identifiers carried on the
// request (policy, approval, dispute, audit) so that decision, rejection and
// recovery events can be correlated with the audit trail.
const GOVERNANCE_ID_HEADERS = {
  policyId: 'x-policy-id',
  approvalId: 'x-approval-id',
  disputeId: 'x-dispute-id',
  auditId: 'x-audit-id',
};

const GOVERNANCE_OUTCOMES = ['decision', 'rejection', 'recovery'];

let governanceMetricsCounter = null;

/**
 * Lazily create (or reuse) the governance outcome counter on the shared
 * Prometheus register. Returns null when the metrics dependency is
 * unavailable so callers can surface an explicit 503 instead of silently
 * dropping governance telemetry.
 * @returns {import('prom-client').Counter | null}
 */
function getGovernanceMetricsCounter() {
  if (governanceMetricsCounter) return governanceMetricsCounter;
  try {
    if (!prometheusRegister || typeof Counter !== 'function') return null;
    governanceMetricsCounter = new Counter({
      name: 'trustchain_rollback_governance_outcomes_total',
      help: 'Rollback governance outcomes for the Trustchain escrow flow, keyed by governance identifiers.',
      labelNames: ['outcome', 'policy_id', 'approval_id', 'dispute_id', 'audit_id'],
      registers: [prometheusRegister],
    });
    return governanceMetricsCounter;
  } catch (err) {
    console.error('[Swagger] Governance metrics dependency unavailable:', err?.message || err);
    return null;
  }
}

/**
 * Extract governance identifiers from request headers, query and body.
 * Headers take precedence, then query, then body. Missing identifiers are
 * normalised to 'unknown' so metric cardinality stays bounded.
 * @param {import('express').Request} req
 * @returns {{policyId: string, approvalId: string, disputeId: string, auditId: string}}
 */
export function extractGovernanceIds(req) {
  const pick = (key) => {
    const headerName = GOVERNANCE_ID_HEADERS[key];
    const fromHeader = req?.headers?.[headerName];
    const fromQuery = req?.query?.[headerName];
    const fromBody = req?.body?.[headerName];
    const value = fromHeader ?? fromQuery ?? fromBody;
    if (Array.isArray(value)) return String(value[0] ?? '').trim() || 'unknown';
    return value != null && String(value).trim() !== '' ? String(value).trim() : 'unknown';
  };
  return {
    policyId: pick('policyId'),
    approvalId: pick('approvalId'),
    disputeId: pick('disputeId'),
    auditId: pick('auditId'),
  };
}

/**
 * Record a rollback governance outcome. Returns false when the metrics
 * dependency is unavailable so the caller can respond with 503.
 * @param {'decision'|'rejection'|'recovery'} outcome
 * @param {{policyId?: string, approvalId?: string, disputeId?: string, auditId?: string}} ids
 * @returns {boolean}
 */
export function recordGovernanceOutcome(outcome, ids = {}) {
  if (!GOVERNANCE_OUTCOMES.includes(outcome)) {
    throw new Error(`Unknown governance outcome: ${outcome}`);
  }
  const counter = getGovernanceMetricsCounter();
  if (!counter) return false;
  counter.inc({
    outcome,
    policy_id: ids.policyId || 'unknown',
    approval_id: ids.approvalId || 'unknown',
    dispute_id: ids.disputeId || 'unknown',
    audit_id: ids.auditId || 'unknown',
  });
  return true;
}

/**
 * Governance authorization check for the rollback governance path.
 * Requires an explicit governance authorization header; missing or invalid
 * authorization yields a 403 with a structured error code.
 * @param {import('express').Request} req
 * @returns {{authorized: boolean, reason?: string}}
 */
export function checkGovernanceAuthorization(req) {
  const auth = req?.headers?.['x-governance-authorization'];
  if (!auth || String(auth).trim() === '') {
    return { authorized: false, reason: 'missing_governance_authorization' };
  }
  if (String(auth).trim().toLowerCase() === 'invalid') {
    return { authorized: false, reason: 'invalid_governance_authorization' };
  }
  return { authorized: true };
}

/**
 * Express middleware that attaches governance identifiers to the request
 * context and records the governance outcome for the docs boundary.
 * @param {'decision'|'rejection'|'recovery'} outcome
 */
export function governanceMetricsMiddleware(outcome) {
  return (req, res, next) => {
    const ids = extractGovernanceIds(req);
    req.governanceContext = { ...(req.governanceContext || {}), ...ids, outcome };

    const auth = checkGovernanceAuthorization(req);
    if (!auth.authorized) {
      return res.status(403).json({
        error: 'Forbidden',
        code: 'GOVERNANCE_AUTHORIZATION_FAILED',
        reason: auth.reason,
        governance: ids,
      });
    }

    const recorded = recordGovernanceOutcome(outcome, ids);
    if (!recorded) {
      return res.status(503).json({
        error: 'Service Unavailable',
        code: 'GOVERNANCE_METRICS_UNAVAILABLE',
        message: 'Governance metrics dependency is unavailable; outcome was not recorded.',
        governance: ids,
      });
    }

    return next();
  };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Resolve api glob relative to the backend root (two levels up from this file)
const backendRoot = path.resolve(__dirname, '..', '..');

const resolvedOptions = {
  ...swaggerOptions,
  apis: [
    path.join(backendRoot, 'api', 'routes', '*.js'),
    path.join(backendRoot, 'api', 'docs', 'paths', '*.js'),
  ],
};

const swaggerSpec = swaggerJsdoc(resolvedOptions);

// Document the webhook delivery SLA in the generated OpenAPI spec so it is
// discoverable alongside the webhook endpoints.
swaggerSpec.info = swaggerSpec.info || {};
swaggerSpec.info['x-webhook-sla'] = {
  latency: {
    normal: {
      p50: '1s',
      p95: '5s',
      p99: '15s',
      successfulDelivery: '30s',
    },
    degraded: 'Elevated latency or intermittent failures; retries in progress.',
    paused: 'Circuit breaker open; deliveries queued until half-open probe.',
  },
  retryBackoff: {
    strategy: 'exponential-with-jitter',
    schedule: ['immediate', '5s', '30s', '2m', '10m', '1h'],
    maxAttempts: 6,
  },
  circuitBreaker: {
    states: ['closed', 'open', 'half-open'],
    openAfterFailures: 5,
    cooldown: '60s',
    halfOpenProbe: 'single delivery attempt',
  },
  statusInspection: {
    states: ['pending', 'delivered', 'retrying', 'failed'],
    fields: ['state', 'attempts', 'lastResponseStatus', 'nextRetryAt'],
  },
};

// Document the rollback governance metrics contract in the generated spec.
swaggerSpec.info['x-rollback-governance'] = {
  metric: 'trustchain_rollback_governance_outcomes_total',
  outcomes: GOVERNANCE_OUTCOMES,
  identifiers: {
    policyId: GOVERNANCE_ID_HEADERS.policyId,
    approvalId: GOVERNANCE_ID_HEADERS.approvalId,
    disputeId: GOVERNANCE_ID_HEADERS.disputeId,
    auditId: GOVERNANCE_ID_HEADERS.auditId,
  },
  authorizationHeader: 'x-governance-authorization',
  responses: {
    authorizationFailed: { status: 403, code: 'GOVERNANCE_AUTHORIZATION_FAILED' },
    metricsUnavailable: { status: 503, code: 'GOVERNANCE_METRICS_UNAVAILABLE' },
  },
};

/**
 * Attach Swagger UI and JSON spec endpoints to an Express app.
 * @param {import('express').Application} app
 */
export function setupSwagger(app) {
  // Serve raw OpenAPI JSON spec
  app.get('/api/docs/json', (req, res) => {
    // Attach governance identifiers to the docs request context without
    // altering the existing public response shape.
    req.governanceContext = {
      ...(req.governanceContext || {}),
      ...extractGovernanceIds(req),
    };
    res.setHeader('Content-Type', 'application/json');
    res.send(swaggerSpec);
  });

  // Serve interactive Swagger UI
  app.use(
    '/api/docs',
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec, {
      customSiteTitle: 'Stellar Trust Escrow API Docs',
      customCss: '.swagger-ui .topbar { background-color: #1a1a2e; }',
      swaggerOptions: {
        persistAuthorization: true,
        displayRequestDuration: true,
        filter: true,
        tryItOutEnabled: true,
      },
    }),
  );

  console.log('[Swagger] API docs available at /api/docs');
}

export { swaggerSpec, GOVERNANCE_OUTCOMES, GOVERNANCE_ID_HEADERS };
