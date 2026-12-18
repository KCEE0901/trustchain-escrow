/**
 * Expiry Routes
 *
 * Endpoints for managing the escrow auto-expiry background job.
 * All routes require authentication.
 *
 * GET  /api/expiry/status       — get background job status
 * POST /api/expiry/run          — manually trigger a run (admin)
 * GET  /api/expiry/pending      — list escrows pending expiry
 * GET  /api/expiry/metrics      — structured per-route request metrics
 */

import express from 'express';
import expiryController from '../controllers/expiryController.js';
import authMiddleware from '../middleware/auth.js';

const router = express.Router();
router.use(authMiddleware);

/** Structured per-route request metrics: count, failures, last duration. */
const metrics = {};
router.use((req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => {
    const m = (metrics[`${req.method} ${req.path}`] ||= { count: 0, failures: 0 });
    m.count += 1;
    if (res.statusCode >= 400) m.failures += 1;
    m.lastStatusCode = res.statusCode;
    m.lastDurationMs = Date.now() - t0;
  });
  next();
});

/**
 * @route  GET /api/expiry/status
 * @desc   Get the current status of the expiry background job
 */
router.get('/status', expiryController.getStatus);

/**
 * @route  POST /api/expiry/run
 * @desc   Manually trigger a single run of the expiry job
 */
router.post('/run', expiryController.triggerRun);

/**
 * @route  GET /api/expiry/pending
 * @desc   List escrows currently past their deadline but not yet expired
 */
router.get('/pending', expiryController.listPendingExpirations);

/**
 * @route  GET /api/expiry/metrics
 * @desc   Structured request metrics for expiry routes
 */
router.get('/metrics', (_req, res) => res.json({ routes: metrics }));

export default router;
