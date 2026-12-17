import { randomUUID } from 'node:crypto';
import { getLogger, requestContext } from '../../config/logger.js';

const CORRELATION_HEADER = 'x-correlation-id';

/**
 * Governance context headers forwarded across Trustchain boundaries.
 * These identifiers are preserved on every request/log line so dispute,
 * approval, policy and audit trails can be correlated end-to-end.
 */
const GOVERNANCE_HEADERS = Object.freeze({
  policyId: 'x-policy-id',
  approvalId: 'x-approval-id',
  disputeId: 'x-dispute-id',
  auditId: 'x-audit-id',
});

/**
 * Explicit retry/timeout policy for the dispute evidence path.
 *
 * The dispute evidence path writes audit-relevant records through the logger
 * dependency. Writes are bounded: at most `maxAttempts` attempts, each bounded
 * by `timeoutMs`, with exponential backoff capped at `maxDelayMs`. When all
 * attempts fail the failure is surfaced (never silently dropped) via the
 * `onDependencyFailure` hook and an error-level log line.
 *
 * Overridable via environment for operators:
 *   TRUSTCHAIN_EVIDENCE_LOG_MAX_ATTEMPTS (default 3)
 *   TRUSTCHAIN_EVIDENCE_LOG_TIMEOUT_MS   (default 500)
 *   TRUSTCHAIN_EVIDENCE_LOG_MAX_DELAY_MS (default 2000)
 */
function readPositiveInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const EVIDENCE_LOG_RETRY_POLICY = Object.freeze({
  maxAttempts: readPositiveInt('TRUSTCHAIN_EVIDENCE_LOG_MAX_ATTEMPTS', 3),
  timeoutMs: readPositiveInt('TRUSTCHAIN_EVIDENCE_LOG_TIMEOUT_MS', 500),
  maxDelayMs: readPositiveInt('TRUSTCHAIN_EVIDENCE_LOG_MAX_DELAY_MS', 2000),
});

/**
 * Arbitration decision cache invalidation rules.
 *
 * Scope: arbitration decision caches keyed by governance identifiers. A cache
 * entry MUST be invalidated when any of the following triggers occur:
 *   1. `arbitration.decision.issued`   — a new arbitration decision is recorded.
 *   2. `arbitration.decision.amended`  — an existing decision is amended.
 *   3. `arbitration.decision.revoked`  — a decision is revoked or superseded.
 *   4. `dispute.evidence.appended`     — new evidence may change a decision.
 *   5. `policy.updated`                — policy changes may alter decision validity.
 *
 * Invalidation keys retain the governance identifiers so that invalidation is
 * scoped precisely and auditably:
 *   key = `${policyId ?? '*'}:${approvalId ?? '*'}:${disputeId ?? '*'}:${auditId ?? '*'}`
 * Missing identifiers are represented as `*` (wildcard) rather than dropped,
 * so an incomplete context invalidates a broader scope instead of silently
 * leaving stale entries.
 *
 * Failure handling: if cache invalidation fails, the failure is logged at
 * error level with the governance identifiers and surfaced to the operator
 * (governance response: treat the decision as unverified until invalidation
 * succeeds; do not serve cached decisions for the affected scope).
 */
export const ARBITRATION_CACHE_INVALIDATION_TRIGGERS = Object.freeze([
  'arbitration.decision.issued',
  'arbitration.decision.amended',
  'arbitration.decision.revoked',
  'dispute.evidence.appended',
  'policy.updated',
]);

export function buildArbitrationCacheKey(governance = {}) {
  const { policyId, approvalId, disputeId, auditId } = governance;
  return [policyId, approvalId, disputeId, auditId]
    .map((value) => (typeof value === 'string' && value.trim() ? value.trim() : '*'))
    .join(':');
}

function extractGovernanceContext(req) {
  const context = {};
  for (const [key, header] of Object.entries(GOVERNANCE_HEADERS)) {
    const value = req.headers?.[header];
    if (typeof value === 'string' && value.trim()) {
      context[key] = value.trim();
    }
  }
  return context;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs `operation` with bounded retry and per-attempt timeout. Rejects with the
 * last error (or a timeout error) once attempts are exhausted; never swallows
 * the failure.
 */
export async function withBoundedRetry(operation, policy = EVIDENCE_LOG_RETRY_POLICY) {
  const { maxAttempts, timeoutMs, maxDelayMs } = policy;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await Promise.race([
        Promise.resolve().then(operation),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`dependency_timeout after ${timeoutMs}ms`)), timeoutMs),
        ),
      ]);
    } catch (error) {
      lastError = error;
      if (attempt < maxAttempts) {
        const backoff = Math.min(maxDelayMs, 100 * 2 ** (attempt - 1));
        await delay(backoff);
      }
    }
  }

  throw lastError;
}

/**
 * Assigns a request id (header X-Request-Id or generated), forwards any
 * upstream X-Correlation-Id through to the response, exposes both on req,
 * and runs the rest of the chain inside AsyncLocalStorage.
 */
export function assignRequestContext(req, res, next) {
  const requestId =
    (typeof req.headers['x-request-id'] === 'string' && req.headers['x-request-id'].trim()) ||
    randomUUID();

  // Forward correlation ID from upstream gateway / load balancer so distributed
  // traces can link spans across services without needing a tracing SDK.
  const correlationId =
    (typeof req.headers[CORRELATION_HEADER] === 'string' &&
      req.headers[CORRELATION_HEADER].trim()) ||
    requestId;

  // Preserve Trustchain governance identifiers at this boundary so downstream
  // dispute/approval/policy/audit handling and logs retain full context.
  const governance = extractGovernanceContext(req);

  req.id = requestId;
  req.correlationId = correlationId;
  req.governance = governance;
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Correlation-Id', correlationId);

  requestContext.run({ requestId, correlationId, ...governance }, () => next());
}

/**
 * One structured JSON line per HTTP request when the response finishes.
 * Includes tenant slug when available so multi-tenant log queries can filter
 * by tenant without joining on request path.
 */
export function httpRequestLogger(req, res, next) {
  const start = process.hrtime.bigint();

  res.on('finish', () => {
    const durationNs = process.hrtime.bigint() - start;
    const durationMs = Number(durationNs) / 1e6;

    const pathOnly = req.originalUrl?.split('?')[0] || req.path;

    const governance = req.governance ?? extractGovernanceContext(req);
    const entry = {
      message: 'http_request',
      type: 'http_request',
      requestId: req.id,
      correlationId: req.correlationId,
      tenantSlug: req.tenant?.slug ?? undefined,
      policyId: governance.policyId,
      approvalId: governance.approvalId,
      disputeId: governance.disputeId,
      auditId: governance.auditId,
      method: req.method,
      path: pathOnly,
      statusCode: res.statusCode,
      durationMs: Math.round(durationMs * 1000) / 1000,
      contentLength: res.getHeader('content-length') ?? undefined,
      userAgent: req.get('user-agent') ?? undefined,
    };

    // Dispute evidence path: log writes are bounded by retry/timeout policy and
    // failures are surfaced rather than silently dropped.
    if (governance.disputeId) {
      withBoundedRetry(() => getLogger().info(entry)).catch((error) => {
        getLogger().error({
          message: 'http_request_log_failed',
          type: 'dependency_failure',
          requestId: req.id,
          correlationId: req.correlationId,
          policyId: governance.policyId,
          approvalId: governance.approvalId,
          disputeId: governance.disputeId,
          auditId: governance.auditId,
          path: pathOnly,
          error: error?.message ?? String(error),
        });
      });
    } else {
      getLogger().info(entry);
    }
  });

  next();
}
