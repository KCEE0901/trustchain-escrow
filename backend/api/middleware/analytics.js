/**
 * Advanced Real-time API Analytics and Usage Tracking Pipeline
 *
 * Intercepts every REST request to measure latency, track HTTP status
 * distributions, and record per-route usage metrics. Metrics are flushed
 * asynchronously to avoid blocking the response path.
 *
 * ## Exported aggregates (for admin dashboards)
 *   analytics.getSnapshot()  – current in-memory metrics
 *   analytics.reset()        – clear counters (e.g. after a flush)
 *
 * ## Configuration (environment variables)
 *   ANALYTICS_FLUSH_INTERVAL_MS  – how often to flush to DB (default 10_000)
 *   ANALYTICS_DB_URL             – InfluxDB / TimescaleDB connection string
 *
 * ## Governance audit trail
 *   Requests carrying governance identifiers (`policyId`, `approvalId`,
 *   `disputeId`, `auditId` via headers `x-<id>`, query, or body) are
 *   authorized via `middleware/authorization.js` and audited via
 *   `services/auditLogger.js`. Identifiers are preserved on
 *   `req.governanceContext` and in per-route metric metadata.
 *   - Unauthorized governance access → 403 `GOVERNANCE_ANALYTICS_UNAUTHORIZED`
 *   - Audit dependency failure       → 503 `GOVERNANCE_AUDIT_DEPENDENCY_FAILED`
 *   Non-governance requests are unaffected.
 *
 * @module middleware/analytics
 */

import { performance } from 'node:perf_hooks';
import { getLogger } from '../../config/logger.js';
import { authorizeGovernanceAccess } from './authorization.js';
import { auditLogger } from '../services/auditLogger.js';

// ── Governance audit trail ────────────────────────────────────────────────────

/** Structured error codes for governance analytics failures. */
export const GOVERNANCE_ERROR_CODES = Object.freeze({
  UNAUTHORIZED: 'GOVERNANCE_ANALYTICS_UNAUTHORIZED',
  AUDIT_DEPENDENCY_FAILED: 'GOVERNANCE_AUDIT_DEPENDENCY_FAILED',
});

const GOVERNANCE_ID_KEYS = ['policyId', 'approvalId', 'disputeId', 'auditId'];

/**
 * Extract governance identifiers from headers, query, and body.
 * Invalid/empty values are ignored rather than silently coerced.
 *
 * @param {import('express').Request} req
 * @returns {{policyId?: string, approvalId?: string, disputeId?: string, auditId?: string}}
 */
function extractGovernanceContext(req) {
  const ctx = {};
  const sources = [req.headers, req.query, req.body];

  for (const key of GOVERNANCE_ID_KEYS) {
    const headerKey = `x-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    const candidates = [
      req.headers?.[headerKey],
      req.query?.[key],
      req.body?.[key],
    ];
    for (const raw of candidates) {
      if (raw === undefined || raw === null) continue;
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value === 'string' && value.trim().length > 0) {
        ctx[key] = value.trim();
        break;
      }
    }
  }
  return ctx;
}

/**
 * Emit a governance audit entry. Returns false when the audit dependency fails
 * so callers can surface a structured 503 instead of dropping context.
 *
 * @param {Object} entry
 * @returns {boolean}
 */
function emitGovernanceAudit(entry) {
  try {
    if (!auditLogger || typeof auditLogger.log !== 'function') {
      throw new Error('auditLogger.log unavailable');
    }
    auditLogger.log({
      type: 'governance_analytics',
      timestamp: new Date().toISOString(),
      ...entry,
    });
    return true;
  } catch (err) {
    try {
      getLogger().warn({
        message: 'governance_audit_dependency_failed',
        error: err?.message,
        ...entry,
      });
    } catch {
      // Logging must never mask the dependency failure.
    }
    return false;
  }
}

// ── In-memory metric store ────────────────────────────────────────────────────

/**
 * @typedef {Object} RouteMetrics
 * @property {number} requests   – total request count
 * @property {number} totalMs    – cumulative latency in ms
 * @property {number} minMs      – minimum observed latency
 * @property {number} maxMs      – maximum observed latency
 * @property {Record<string,number>} statusCodes – count per HTTP status code
 * @property {Record<string,number>} methods     – count per HTTP method
 */

/** @type {Map<string, RouteMetrics>} */
const routeMetrics = new Map();

/** Global counters */
const globalCounters = {
  totalRequests: 0,
  totalErrors: 0, // 4xx + 5xx
  totalLatencyMs: 0,
};

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Normalise a URL path by replacing numeric/UUID segments with placeholders
 * so that `/escrows/123` and `/escrows/456` map to the same route key.
 *
 * @param {string} path
 * @returns {string}
 */
function normalisePath(path) {
  return path
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:uuid')
    .replace(/\/\d+/g, '/:id');
}

/**
 * Return or create a RouteMetrics entry for the given key.
 *
 * @param {string} key
 * @returns {RouteMetrics}
 */
function getOrCreate(key) {
  if (!routeMetrics.has(key)) {
    routeMetrics.set(key, {
      requests: 0,
      totalMs: 0,
      minMs: Infinity,
      maxMs: 0,
      statusCodes: {},
      methods: {},
    });
  }
  return routeMetrics.get(key);
}

/**
 * Record a completed request into the in-memory store.
 * Called asynchronously via setImmediate so it never blocks the response.
 *
 * @param {string} method
 * @param {string} rawPath
 * @param {number} statusCode
 * @param {number} durationMs
 */
function record(method, rawPath, statusCode, durationMs, governanceContext) {
  const route = normalisePath(rawPath);
  const key = `${method} ${route}`;
  const m = getOrCreate(key);

  m.requests += 1;
  m.totalMs += durationMs;
  if (durationMs < m.minMs) m.minMs = durationMs;
  if (durationMs > m.maxMs) m.maxMs = durationMs;

  const sc = String(statusCode);
  m.statusCodes[sc] = (m.statusCodes[sc] ?? 0) + 1;
  m.methods[method] = (m.methods[method] ?? 0) + 1;

  if (governanceContext && Object.keys(governanceContext).length > 0) {
    if (!m.governance) m.governance = {};
    for (const [k, v] of Object.entries(governanceContext)) {
      if (!m.governance[k]) m.governance[k] = {};
      m.governance[k][v] = (m.governance[k][v] ?? 0) + 1;
    }
  }

  globalCounters.totalRequests += 1;
  globalCounters.totalLatencyMs += durationMs;
  if (statusCode >= 400) globalCounters.totalErrors += 1;
}

// ── Async DB flush ────────────────────────────────────────────────────────────

const FLUSH_INTERVAL_MS = Number(process.env.ANALYTICS_FLUSH_INTERVAL_MS ?? 10_000);

/**
 * Flush current metrics snapshot to the configured time-series database.
 * Runs in the background; errors are logged but never propagate to requests.
 */
async function flushToDatabase() {
  const snapshot = getSnapshot();
  if (snapshot.totalRequests === 0) return;

  const logger = getLogger();

  try {
    const dbUrl = process.env.ANALYTICS_DB_URL;
    if (dbUrl) {
      // Write to InfluxDB line protocol or TimescaleDB via HTTP.
      // The actual HTTP call is intentionally kept dependency-free here;
      // operators can swap in their preferred client.
      const lines = snapshot.routes.map(({ route, metrics }) => {
        const avg = metrics.requests > 0 ? metrics.totalMs / metrics.requests : 0;
        return (
          `api_route,route=${encodeURIComponent(route)} ` +
          `requests=${metrics.requests}i,` +
          `avg_latency_ms=${avg.toFixed(3)},` +
          `min_latency_ms=${metrics.minMs === Infinity ? 0 : metrics.minMs.toFixed(3)},` +
          `max_latency_ms=${metrics.maxMs.toFixed(3)} ` +
          `${Date.now()}000000`
        );
      });

      await fetch(dbUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: lines.join('\n'),
      });
    }

    logger.info({
      message: 'analytics_flush',
      type: 'analytics',
      totalRequests: snapshot.totalRequests,
      totalErrors: snapshot.totalErrors,
      avgLatencyMs: snapshot.avgLatencyMs,
      routeCount: snapshot.routes.length,
    });
  } catch (err) {
    logger.warn({ message: 'analytics_flush_error', error: err?.message });
  }
}

// Start background flush loop (no-op if interval is 0)
if (FLUSH_INTERVAL_MS > 0) {
  setInterval(flushToDatabase, FLUSH_INTERVAL_MS).unref();
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Returns a point-in-time snapshot of all collected metrics.
 *
 * @returns {{
 *   totalRequests: number,
 *   totalErrors: number,
 *   avgLatencyMs: number,
 *   routes: Array<{route: string, metrics: RouteMetrics}>
 * }}
 */
export function getSnapshot() {
  const avg =
    globalCounters.totalRequests > 0
      ? globalCounters.totalLatencyMs / globalCounters.totalRequests
      : 0;

  return {
    totalRequests: globalCounters.totalRequests,
    totalErrors: globalCounters.totalErrors,
    avgLatencyMs: Math.round(avg * 1000) / 1000,
    routes: Array.from(routeMetrics.entries()).map(([route, metrics]) => ({
      route,
      metrics: {
        ...metrics,
        statusCodes: { ...metrics.statusCodes },
        ...(metrics.governance
          ? {
              governance: Object.fromEntries(
                Object.entries(metrics.governance).map(([k, v]) => [k, { ...v }]),
              ),
            }
          : {}),
      },
    })),
  };
}

/**
 * Reset all in-memory counters (e.g. after a successful DB flush).
 */
export function reset() {
  routeMetrics.clear();
  globalCounters.totalRequests = 0;
  globalCounters.totalErrors = 0;
  globalCounters.totalLatencyMs = 0;
}

// ── Middleware ────────────────────────────────────────────────────────────────

/**
 * Express middleware that measures request latency and records analytics.
 * Recording is deferred via setImmediate so it never adds latency to responses.
 *
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
const analyticsMiddleware = (req, res, next) => {
  const startMs = performance.now();
  const governanceContext = extractGovernanceContext(req);
  const hasGovernanceContext = Object.keys(governanceContext).length > 0;

  // Preserve governance identifiers on the request context for downstream
  // handlers and audit consumers.
  req.governanceContext = governanceContext;

  if (hasGovernanceContext) {
    const decision = authorizeGovernanceAccess(req, governanceContext);

    if (!decision?.authorized) {
      const audited = emitGovernanceAudit({
        decision: 'rejected',
        reason: decision?.reason ?? 'unauthorized',
        actor: req.user?.walletAddress ?? req.walletAddress ?? null,
        method: req.method,
        path: req.originalUrl?.split('?')[0] ?? req.path,
        ...governanceContext,
      });

      if (!audited) {
        return res.status(503).json({
          error: GOVERNANCE_ERROR_CODES.AUDIT_DEPENDENCY_FAILED,
          message: 'Governance audit trail unavailable; request rejected.',
        });
      }

      return res.status(403).json({
        error: GOVERNANCE_ERROR_CODES.UNAUTHORIZED,
        message: 'Unauthorized governance analytics access.',
      });
    }

    const audited = emitGovernanceAudit({
      decision: 'approved',
      actor: req.user?.walletAddress ?? req.walletAddress ?? null,
      method: req.method,
      path: req.originalUrl?.split('?')[0] ?? req.path,
      ...governanceContext,
    });

    if (!audited) {
      return res.status(503).json({
        error: GOVERNANCE_ERROR_CODES.AUDIT_DEPENDENCY_FAILED,
        message: 'Governance audit trail unavailable; request rejected.',
      });
    }
  }

  res.on('finish', () => {
    const durationMs = performance.now() - startMs;
    const rawPath = req.originalUrl?.split('?')[0] ?? req.path;

    // Prefix the metric key with the tenant slug so per-tenant dashboards can
    // filter without post-processing, and aggregate keys remain unambiguous
    // across tenants that share the same route patterns.
    const tenantPrefix = req.tenant?.slug ? `[${req.tenant.slug}] ` : '';
    const path = `${tenantPrefix}${rawPath}`;

    // Defer recording to avoid blocking the response
    setImmediate(() =>
      record(req.method, path, res.statusCode, durationMs, governanceContext),
    );
  });

  next();
};

export default analyticsMiddleware;

// ── Regression checks (governance decision / rejection / recovery) ────────────

/**
 * Lightweight self-check used by tests to verify governance behavior without
 * requiring a full Express stack. Returns true when all assertions pass.
 *
 * @returns {boolean}
 */
export function __runGovernanceRegressionChecks() {
  const results = [];
  const makeRes = () => {
    const res = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
      on() {},
    };
    return res;
  };

  // 1. Decision: authorized governance request proceeds.
  const reqOk = {
    method: 'GET',
    originalUrl: '/api/escrows/1',
    headers: { 'x-policy-id': 'pol-1' },
    query: {},
    body: {},
    user: { walletAddress: '0xabc', isAdmin: true },
  };
  const resOk = makeRes();
  let nextCalled = false;
  analyticsMiddleware(reqOk, resOk, () => {
    nextCalled = true;
  });
  results.push(nextCalled === true && reqOk.governanceContext.policyId === 'pol-1');

  // 2. Rejection: unauthorized governance request returns 403.
  const reqDenied = {
    method: 'GET',
    originalUrl: '/api/escrows/1',
    headers: { 'x-dispute-id': 'disp-1' },
    query: {},
    body: {},
  };
  const resDenied = makeRes();
  analyticsMiddleware(reqDenied, resDenied, () => {});
  results.push(
    resDenied.statusCode === 403 &&
      resDenied.body?.error === GOVERNANCE_ERROR_CODES.UNAUTHORIZED,
  );

  // 3. Recovery: non-governance requests keep existing behavior.
  const reqPlain = {
    method: 'GET',
    originalUrl: '/api/health',
    headers: {},
    query: {},
    body: {},
  };
  const resPlain = makeRes();
  let plainNext = false;
  analyticsMiddleware(reqPlain, resPlain, () => {
    plainNext = true;
  });
  results.push(plainNext === true && resPlain.statusCode === 200);

  return results.every(Boolean);
}
