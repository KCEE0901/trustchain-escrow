import { Router } from 'express';
import { pool } from '../websocket/handlers.js';

const router = Router();

/**
 * WebSocket metrics are live process state. Do not cache this response: a
 * cached value would hide connection churn and make operators act on stale
 * health data. There is no invalidation event for every pool metric update,
 * so the route explicitly opts out of intermediary and browser caches.
 */
router.get('/', (_req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    Pragma: 'no-cache',
    Expires: '0',
  });
  res.status(200).json(pool.getMetrics());
});

export default router;
