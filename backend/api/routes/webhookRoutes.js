import express from 'express';
import { idempotencyMiddleware } from '../../lib/idempotency.js';
import webhookController from '../controllers/webhookController.js';
import { createSlidingWindowRateLimiter } from '../middleware/rateLimiter.js';
import { buildCacheKey, cacheResponse, invalidateOn, TTL } from '../middleware/cache.js';

const router = express.Router();

// Webhook subscriptions are write operations that provision persistent server
// resources. A single authenticated user could otherwise flood the table with
// thousands of subscriptions in seconds. 10 per 10-minute window is generous
// for legitimate use while making enumeration / DoS impractical.
const subscribeRateLimit = createSlidingWindowRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 10,
  prefix: 'webhook-subscribe',
  keyGenerator: (req) =>
    req.user?.address
      ? `webhook-subscribe:addr:${req.user.address}`
      : `webhook-subscribe:ip:${req.ip ?? 'unknown'}`,
  message: 'Too many webhook subscription requests — try again later',
});

// Subscription lists are private to the authenticated wallet. The actor is
// part of the key because the default cache key only scopes by tenant and
// would otherwise allow one wallet to receive another wallet's list.
const actorCacheKey = (req) =>
  `${buildCacheKey(req)}:actor:${encodeURIComponent(req.user?.address ?? 'unknown')}`;
const actorCacheTags = (req) => [`webhooks`, `webhooks:actor:${req.user?.address ?? 'unknown'}`];

// Mutations invalidate the same actor-scoped tag used by the list endpoint.
// Delivery history remains uncached because queued retries can change it
// independently of an HTTP request.
router.post(
  '/subscribe',
  subscribeRateLimit,
  invalidateOn({ tags: actorCacheTags }),
  idempotencyMiddleware,
  webhookController.subscribe,
);
router.get(
  '/',
  cacheResponse({ ttl: TTL.LIST, tags: actorCacheTags, keyFn: actorCacheKey }),
  webhookController.listSubscriptions,
);
router.delete(
  '/:id',
  invalidateOn({ tags: (req) => [...actorCacheTags(req), `webhook:${req.params.id}`] }),
  webhookController.deleteSubscription,
);
router.get(
  '/:id/deliveries',
  (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  },
  webhookController.getDeliveries,
);

export default router;
