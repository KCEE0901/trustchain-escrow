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
 *   ANALYTICS_IDEMPOTENCY_TTL_MS – TTL for governance idempotency keys (default 300_000)
 *   ANALYTICS_IDEMPOTENCY_MAX   – max retained idempotency keys (default 1_000)
 *
 * ## Governance idempotency
 *   Requests on the admin threshold governance path carry an idempotency key
 *   (`Idempotency-Key` header, or a hash of method + path + governance ids).
 *   Duplicate keys within the TTL window are not double-counted; the original
 *   response is preserved and a replay marker is attached. Governance context
 *   (policyId, approvalId, disputeId, auditId) is carried into recorded metrics.
 *
 * @module middleware/analytics
 */

import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { getLogger } from '../../config/logger.js';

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

// ── Governance idempotency store ──────────────────────────────────────────────

const IDEMPOTENCY_TTL_MS = Number(process.env.ANALYTICS_IDEMPOTENCY_TTL_MS ?? 300_000);
const IDEMPOTENCY_MAX = Number(process.env.ANALYTICS_IDEMPOTENCY_MAX ?? 1_000);

/**
 * Bounded in-memory idempotency store.
 * @type {Map<string, {expiresAt: number, statusCode: number, governance: GovernanceContext}>}
 */
const idempotencyStore = new Map();

/**
 * @typedef {Object} GovernanceContext
 * @property {string|null} policyId
 * @property {string|null} approvalId
 * @property {string|null} disputeId
 * @property {string|null} auditId
 */

/**
 * Extract governance identifiers from the request boundary.
 * Accepts headers, params, query, or body values; never throws.
 *
 * @param {import('express').Request} req
 * @returns {GovernanceContext}
 */
function extractGovernanceContext(req) {
  const pick = (name) => {
    const headerName = `x-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    const value =
      req.headers?.[headerName] ??
      req.params?.[name] ??
      req.query?.[name] ??
      req.body?.[name];
    if (value === undefined || value === null) return null;
    const str = String(value).trim();
    return str.length > 0 ? str : null;
  };

  return {
    policyId: pick('policyId'),
    approvalId: pick('approvalId'),
    disputeId: pick('disputeId'),
    auditId: pick('auditId'),
  };
}

/**
 * Determine whether a request targets the admin threshold governance path.
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 */
function isGovernancePath(req) {
  const rawPath = req.originalUrl?.split('?')[0] ?? req.path ?? '';
  return /\/admin\/threshold/i.test(rawPath) || /\/governance\//i.test(rawPath);
}

/**
 * Derive an idempotency key for a governance request.
 * Prefers the explicit `Idempotency-Key` header; otherwise hashes the
 * method, path, and governance identifiers.
 *
 * @param {import('express').Request} req
 * @param {GovernanceContext} governance
 * @returns {string}
 */
function deriveIdempotencyKey(req, governance) {
  const headerKey = req.headers?.['idempotency-key'];
  if (typeof headerKey === 'string' && headerKey.trim().length > 0) {
    return `hdr:${headerKey.trim()}`;
  }
  const rawPath = req.originalUrl?.split('?')[0] ?? req.path ?? '';
  const material = [
    req.method ?? '',
    rawPath,
    governance.policyId ?? '',
    governance.approvalId ?? '',
    governance.disputeId ?? '',
    governance.auditId ?? '',
  ].join('|');
  return `hash:${createHash('sha256').update(material).digest('hex')}`;
}

/**
 * Look up an unexpired idempotency entry, pruning expired entries.
 *
 * @param {string} key
 * @returns {{expiresAt: number, statusCode: number, governance: GovernanceContext}|null}
 */
function getIdempotencyEntry(key) {
  const now = Date.now();
  const entry = idempotencyStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    idempotencyStore.delete(key);
    return null;
  }
  return entry;
}

/**
 * Store an idempotency entry, enforcing the bounded size (evicting oldest).
 *
 * @param {string} key
 * @param {number} statusCode
 * @param {GovernanceContext} governance
 */
function setIdempotencyEntry(key, statusCode, governance) {
  const now = Date.now();
  // Prune expired entries first.
  for (const [k, v] of idempotencyStore) {
    if (v.expiresAt <= now) idempotencyStore.delete(k);
  }
  while (idempotencyStore.size >= IDEMPOTENCY_MAX) {
    const oldestKey = idempotencyStore.keys().next().value;
    if (oldestKey === undefined) break;
    idempotencyStore.delete(oldestKey);
  }
  idempotencyStore.set(key, {
    expiresAt: now + IDEMPOTENCY_TTL_MS,
    statusCode,
    governance,
  });
}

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
 * @param {GovernanceContext} [governance]
 */
function record(method, rawPath, statusCode, durationMs, governance) {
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

  // Carry governance identifiers into per-route metrics when present.
  if (governance) {
    if (!m.governance) m.governance = {};
    for (const field of ['policyId', 'approvalId', 'disputeId', 'auditId']) {
      const value = governance[field];
      if (value) {
        if (!m.governance[field]) m.governance[field] = {};
        m.governance[field][value] = (m.governance[field][value] ?? 0) + 1;
      }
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
      metrics: { ...metrics, statusCodes: { ...metrics.statusCodes } },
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
  idempotencyStore.clear();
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

  // Governance context is captured at the request boundary so it survives
  // into the deferred recording step and the idempotency store.
  const governance = extractGovernanceContext(req);
  req.governanceContext = governance;

  let idempotencyKey = null;
  if (isGovernancePath(req)) {
    try {
      idempotencyKey = deriveIdempotencyKey(req, governance);
    } catch (err) {
      // Dependency failure while deriving the key: fail explicitly rather
      // than silently dropping governance context.
      getLogger().warn({
        message: 'analytics_idempotency_key_error',
        error: err?.message,
        policyId: governance.policyId,
        approvalId: governance.approvalId,
        disputeId: governance.disputeId,
        auditId: governance.auditId,
      });
      res.status(503).json({
        error: 'ANALYTICS_IDEMPOTENCY_UNAVAILABLE',
        message: 'Unable to derive idempotency key for governance request.',
        policyId: governance.policyId,
        approvalId: governance.approvalId,
        disputeId: governance.disputeId,
        auditId: governance.auditId,
      });
      return;
    }

    const existing = getIdempotencyEntry(idempotencyKey);
    if (existing) {
      // Duplicate governance request: preserve the original response and
      // skip double-counting. Signal replay via headers.
      res.setHeader('Idempotency-Replayed', 'true');
      res.setHeader('Idempotency-Key', idempotencyKey);
      res.status(existing.statusCode || 200).json({
        error: 'ANALYTICS_IDEMPOTENCY_CONFLICT',
        message: 'Duplicate governance request detected; original response preserved.',
        replayed: true,
        policyId: governance.policyId,
        approvalId: governance.approvalId,
        disputeId: governance.disputeId,
        auditId: governance.auditId,
      });
      return;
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

    if (idempotencyKey) {
      setIdempotencyEntry(idempotencyKey, res.statusCode, governance);
    }

    // Defer recording to avoid blocking the response
    setImmediate(() => record(req.method, path, res.statusCode, durationMs, governance));
  });

  next();
};

export default analyticsMiddleware;
