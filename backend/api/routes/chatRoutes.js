import express from 'express';
import authMiddleware from '../middleware/auth.js';
import { distributeRoomKey, getRoomKey, sendMessage, getMessages } from '../controllers/chatController.js';

const router = express.Router();
router.use(authMiddleware);

// Structured per-request metrics for chat governance flows (#903).
router.use((req, res, next) => {
  const startedAt = process.hrtime.bigint();
  res.on('finish', () => {
    console.info(
      JSON.stringify({
        event: 'chat.request',
        method: req.method,
        route: req.route?.path ?? req.path,
        escrowId: req.params?.escrowId ?? req.path.split('/')[1],
        userId: req.user?.id,
        statusCode: res.statusCode,
        outcome: res.statusCode >= 400 ? 'rejected' : 'ok',
        durationMs: Number(process.hrtime.bigint() - startedAt) / 1e6,
      })
    );
  });
  next();
});

router.post('/:escrowId/room-key', distributeRoomKey);
router.get('/:escrowId/room-key', getRoomKey);
router.post('/:escrowId/messages', sendMessage);
router.get('/:escrowId/messages', getMessages);

export default router;
