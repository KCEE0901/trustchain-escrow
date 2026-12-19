/**
 * Metrics & Health Routes
 *
 * GET /metrics  — Prometheus text format (protected by METRICS_TOKEN if set)
 * GET /health   — Enhanced liveness/readiness check
 */

import express from 'express';
import { register, cacheSize } from '../../lib/metrics.js';
import cache from '../../lib/cache.js';
import { idempotencyMiddleware } from '../../lib/idempotency.js';

const router = express.Router();

const requestId = (req) => req.id || req.headers['x-request-id'] || null;
const errorResponse = (res, status, code, message, req) =>
  res.status(status).json({ error: { code, message, requestId: requestId(req) } });

// ── Optional bearer-token protection for /metrics ─────────────────────────────
function metricsAuth(req, res, next) {
  req.auditContext = {
    ...(req.auditContext || {}),
    action: 'metrics.read',
    requestId: requestId(req),
  };
  const token = process.env.METRICS_TOKEN;
  if (!token) return next(); // no token configured → open (fine for internal networks)

  const auth = req.headers.authorization || '';
  if (auth === `Bearer ${token}`) return next();

  return errorResponse(res, 401, 'METRICS_UNAUTHORIZED', 'Unauthorized', req);
}

// ── GET /metrics ──────────────────────────────────────────────────────────────
router.get('/', idempotencyMiddleware, metricsAuth, async (req, res) => {
  try {
    // Keep cache size gauge in sync
    cacheSize.set(cache.size());

    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (err) {
    return errorResponse(res, 503, 'METRICS_UNAVAILABLE', err.message, req);
  }
});

export default router;
