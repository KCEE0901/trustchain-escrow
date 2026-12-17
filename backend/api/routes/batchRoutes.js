import express from 'express';
import { handleBatch } from '../controllers/batchController.js';

const router = express.Router();

const MAX_BATCH_SIZE = parseInt(process.env.MAX_BATCH_SIZE || '20', 10);

/**
 * Optional pagination over the submitted batch (#902): ?offset=N&limit=M.
 * limit is capped at MAX_BATCH_SIZE; X-Batch-Total / X-Batch-Offset / X-Batch-Limit
 * headers let callers resume with the next page.
 */
function paginateBatch(req, res, next) {
  if (!Array.isArray(req.body)) return next();
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
  const limit = req.query.limit === undefined ? MAX_BATCH_SIZE : Number(req.query.limit);
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1) {
    return res.status(400).json({ error: 'offset must be an integer >= 0 and limit an integer >= 1.' });
  }
  if (limit > MAX_BATCH_SIZE) {
    return res.status(400).json({ error: `limit exceeds maximum allowed (${MAX_BATCH_SIZE}).` });
  }
  if (req.query.offset === undefined && req.query.limit === undefined) return next();
  res.set({
    'X-Batch-Total': String(req.body.length),
    'X-Batch-Offset': String(offset),
    'X-Batch-Limit': String(limit),
  });
  req.body = req.body.slice(offset, offset + limit);
  next();
}

/**
 * @route  POST /api/batch
 * @desc   Execute multiple API requests in a single call.
 * @body   Array of { method, url, body?, headers? }
 * @query  offset?, limit? (limit <= MAX_BATCH_SIZE)
 */
router.post('/', paginateBatch, handleBatch);

export default router;
