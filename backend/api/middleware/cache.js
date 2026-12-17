/**
 * HTTP Response Cache Middleware
 *
 * Drop-in Express middleware that caches GET responses and handles
 * cache invalidation for mutating requests.
 *
 * ## Usage
 *
 * ### Cache a route
 *
 *   import { cacheResponse } from '../middleware/cache.js';
 *
 *   router.get('/', cacheResponse({ ttl: 30, tags: ['escrows'] }), controller.list);
 *   router.get('/:id', cacheResponse({ ttl: 60, tags: req => [`escrow:${req.params.id}`] }), controller.get);
 *
 * ### Invalidate on mutation
 *
 *   import { invalidateOn } from '../middleware/cache.js';
 *
 *   router.post('/', invalidateOn({ tags: ['escrows'] }), controller.create);
 *   router.patch('/:id', invalidateOn({ tags: req => [`escrow:${req.params.id}`, 'escrows'] }), controller.update);
 *
 * ## Cache key
 *
 * Default: `t:<tenant-slug>:http:<method>:<path>:<sha256-query-16chars>`
 * Public (tenantless) routes fall back to `t:_global:...`.
 * Override with the `keyFn` option — custom keyFn MUST include tenant context
 * to avoid cross-tenant collisions.
 *
 * ## TTL configuration
 *
 * Per-route TTL via the `ttl` option (seconds).
 * Global defaults via environment variables:
 *
 *   CACHE_TTL_DEFAULT=60
 *   CACHE_TTL_LIST=15
 *   CACHE_TTL_DETAIL=30
 *   CACHE_TTL_LEADERBOARD=300
 *   CACHE_TTL_EVENTS=15
 *   CACHE_TTL_REPUTATION=60
 *   CACHE_TTL_STATIC=600
 *
 * Each must be a whole number of seconds in [1, MAX_TTL_SECONDS]; invalid
 * values (and invalid middleware options) throw at startup.
 *
 * ## Timeout and retry contract
 *
 * Every cache backend operation (`get`, `setWithTags`, `invalidate*`) is
 * wrapped in a bounded retry-with-timeout helper:
 *
 *   - Each attempt is bounded by `CACHE_OP_TIMEOUT_MS` (default 250 ms).
 *   - Up to `CACHE_RETRY_ATTEMPTS` retries follow a failed/timed-out attempt
 *     (default 2 retries, i.e. 3 attempts total), spaced by
 *     `CACHE_RETRY_BACKOFF_MS` (default 25 ms) with linear backoff.
 *
 * Failure handling is explicit and never silently drops data:
 *
 *   - Reads: on timeout or exhausted retries the request falls through to the
 *     handler with `X-Cache: BYPASS` and a structured warning is logged with
 *     the governance identifiers (`policyId`, `approvalId`, `disputeId`,
 *     `auditId`) carried on the request.
 *   - Writes: on timeout or exhausted retries the failure is logged (with the
 *     same governance identifiers) and the response is marked with
 *     `X-Cache-Write: FAILED` so callers can detect the lost cache write.
 *   - Invalidation: on timeout or exhausted retries the failure is logged and
 *     the request continues; the mutation itself is never blocked.
 *
 * @module middleware/cache
 */

import { createHash } from 'crypto';
import cache from '../../lib/cache.js';
import { createSingleFlight, gracefullyDegrade } from '../../lib/operationalControls.js';
import { createModuleLogger } from '../../config/logger.js';

const log = createModuleLogger('middleware.cache');

/** Returned in place of a cache read when the cache backend is unavailable. */
const BYPASS = Symbol('cache.bypass');

/** Per-attempt timeout for a cache backend operation (milliseconds). */
export const CACHE_OP_TIMEOUT_MS = 250;

/** Number of retries after a failed or timed-out cache operation attempt. */
export const CACHE_RETRY_ATTEMPTS = 2;

/** Base backoff between cache operation retries (milliseconds, linear). */
export const CACHE_RETRY_BACKOFF_MS = 25;

/** Governance identifiers preserved across cache boundaries for audit trails. */
const GOVERNANCE_IDS = ['policyId', 'approvalId', 'disputeId', 'auditId'];

/**
 * Extracts governance identifiers from the request without leaking tenant data.
 *
 * @param {import('express').Request} [req]
 * @returns {Record<string, string|undefined>}
 */
function governanceContext(req) {
  const ctx = {};
  if (!req) return ctx;
  for (const id of GOVERNANCE_IDS) {
    const value = req[id] ?? req.governance?.[id] ?? req.params?.[id];
    if (value !== undefined && value !== null) ctx[id] = String(value);
  }
  return ctx;
}

/**
 * Logs a cache backend failure without keys, values, tenant data or error text
 * (driver errors can echo keys), so log lines stay deterministic.
 */
function degraded(operation, fallback, req) {
  return () => {
    log.warn({
      message: 'cache_backend_unavailable',
      operation,
      ...governanceContext(req),
    });
    return fallback;
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs a cache backend operation with a per-attempt timeout and bounded retries.
 *
 * @template T
 * @param {string} operation
 * @param {() => Promise<T>} fn
 * @param {import('express').Request} [req]
 * @returns {Promise<{ ok: true, value: T } | { ok: false, reason: 'timeout'|'error' }>}
 */
async function runCacheOp(operation, fn, req) {
  let lastReason = 'error';
  for (let attempt = 0; attempt <= CACHE_RETRY_ATTEMPTS; attempt += 1) {
    let timer;
    try {
      const value = await Promise.race([
        Promise.resolve().then(fn),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error('cache_operation_timeout');
            err.code = 'CACHE_OP_TIMEOUT';
            reject(err);
          }, CACHE_OP_TIMEOUT_MS);
        }),
      ]);
      return { ok: true, value };
    } catch (err) {
      lastReason = err?.code === 'CACHE_OP_TIMEOUT' ? 'timeout' : 'error';
      if (attempt < CACHE_RETRY_ATTEMPTS) {
        await sleep(CACHE_RETRY_BACKOFF_MS * (attempt + 1));
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  log.warn({
    message: 'cache_operation_failed',
    operation,
    reason: lastReason,
    attempts: CACHE_RETRY_ATTEMPTS + 1,
    ...governanceContext(req),
  });
  return { ok: false, reason: lastReason };
}

// ── Configuration validation ──────────────────────────────────────────────────

/** Upper bound for any cache TTL (seconds). */
export const MAX_TTL_SECONDS = 86400;

const TTL_SETTINGS = {
  DEFAULT: ['CACHE_TTL_DEFAULT', 60],
  LIST: ['CACHE_TTL_LIST', 15],
  DETAIL: ['CACHE_TTL_DETAIL', 30],
  LEADERBOARD: ['CACHE_TTL_LEADERBOARD', 300],
  EVENTS: ['CACHE_TTL_EVENTS', 15],
  REPUTATION: ['CACHE_TTL_REPUTATION', 60],
  STATIC: ['CACHE_TTL_STATIC', 600],
};

/** Messages name the offending setting but never echo its value. */
function configError(message) {
  const err = new Error(`Invalid cache configuration: ${message}`);
  err.code = 'CACHE_CONFIG_INVALID';
  return err;
}

function isValidTtl(value) {
  return Number.isInteger(value) && value >= 1 && value <= MAX_TTL_SECONDS;
}

/**
 * Parses and validates the CACHE_TTL_* settings, failing fast on bad input.
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {Record<keyof typeof TTL_SETTINGS, number>}
 */
export function validateCacheConfig(env = process.env) {
  const ttl = {};
  for (const [name, [setting, fallback]] of Object.entries(TTL_SETTINGS)) {
    const raw = env[setting]?.trim();
    if (!raw) {
      ttl[name] = fallback;
      continue;
    }
    const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!isValidTtl(value)) {
      throw configError(
        `${setting} must be a whole number of seconds between 1 and ${MAX_TTL_SECONDS}`,
      );
    }
    ttl[name] = value;
  }
  return Object.freeze(ttl);
}

function assertListOption(fn, name, value) {
  if (!Array.isArray(value) && typeof value !== 'function') {
    throw configError(`${fn} option "${name}" must be an array or a function`);
  }
}

// ── TTL presets (overridable via env) ─────────────────────────────────────────

export const TTL = validateCacheConfig();

// ── Key builder ───────────────────────────────────────────────────────────────

/**
 * Builds a deterministic cache key from the request, scoped by tenant slug.
 *
 * Keys are prefixed with `t:<slug>:` so two tenants requesting the same path
 * never collide. The `_global` sentinel is used for requests that have no
 * tenant (health checks, public metrics).
 *
 * Query params are sorted and SHA-256 hashed (first 16 hex chars) to keep
 * long query strings from bloating Redis key storage.
 *
 * @param {import('express').Request} req
 * @returns {string}
 */
export function buildCacheKey(req) {

  const tenantSlug = req.tenant?.slug ?? '_global';
  const sortedQuery = Object.keys(req.query)
    .sort()
    .map((k) => `${k}=${req.query[k]}`)
    .join('&');
  const queryPart = sortedQuery
    ? ':' + createHash('sha256').update(sortedQuery).digest('hex').slice(0, 16)
    : '';
  return `t:${tenantSlug}:http:${req.method}:${req.path}${queryPart}`;
}

/**
 * Prefixes a tag with the request's tenant id so Tenant A's tag invalidation
 * never touches Tenant B's cached entries.
 * Falls back to the bare tag for tenantless (public) routes.
 *
 * @param {string} tag
 * @param {import('express').Request} req
 * @returns {string}
 */
function tenantTag(tag, req) {
  const tenantId = req.tenant?.id;
  return tenantId ? `t:${tenantId}:${tag}` : tag;
}

// ── Cache response middleware ─────────────────────────────────────────────────

/** Coalesces concurrent misses per tenant-scoped cache key. */
const inflightMisses = createSingleFlight();

/**
 * @typedef {Object} CacheOptions
 * @property {number}                          [ttl]    — TTL in seconds (default: TTL.DEFAULT)
 * @property {string[]|(req)=>string[]}        [tags]   — invalidation tags
 * @property {(req)=>string}                   [keyFn]  — custom key builder
 * @property {(req,res)=>boolean}              [skip]   — return true to bypass cache
 */

/**
 * Middleware that serves cached responses for GET requests and stores
 * fresh responses in the cache after the controller runs.
 *
 * @param {CacheOptions} [options]
 * @returns {import('express').RequestHandler}
 */
export function cacheResponse(options = {}) {
  const { ttl = TTL.DEFAULT, tags = [], keyFn = buildCacheKey, skip } = options;
  if (!isValidTtl(ttl)) {
    throw configError(
      `cacheResponse option "ttl" must be a whole number of seconds between 1 and ${MAX_TTL_SECONDS}`,
    );
  }
  assertListOption('cacheResponse', 'tags', tags);
  if (typeof keyFn !== 'function') throw configError('cacheResponse option "keyFn" must be a function');
  if (skip !== undefined && typeof skip !== 'function') {
    throw configError('cacheResponse option "skip" must be a function');
  }

  return async (req, res, next) => {
    // Only cache GET / HEAD requests
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();

    // Allow per-request bypass (e.g. authenticated writes, admin routes)
    if (skip && skip(req, res)) return next();

    const key = keyFn(req);

    // ── Cache hit ─────────────────────────────────────────────────────────────
    const read = await runCacheOp('get', () => cache.get(key), req);

    // ── Backend unavailable: pass straight through to the handler ─────────────
    // Nothing is served from or written to the cache, so a failed read can
    // never fall back to another tenant's entry.
    if (!read.ok) {
      log.warn({
        message: 'cache_backend_unavailable',
        operation: 'get',
        reason: read.reason,
        ...governanceContext(req),
      });
      res.setHeader('X-Cache', 'BYPASS');
      return next();
    }
    const cached = read.value;
    if (cached !== null) return sendHit(res, key, cached);

    // ── Concurrent miss for the same tenant-scoped key ────────────────────────
    // Another request is already producing this entry: reuse its result rather
    // than running the handler and cache write a second time.
    if (inflightMisses.has(key)) {
      const shared = await inflightMisses(key, () => undefined);
      if (shared !== undefined) return sendHit(res, key, shared);
      res.setHeader('X-Cache', 'MISS');
      res.setHeader('X-Cache-Key', key);
      return next();
    }

    res.setHeader('X-Cache', 'MISS');
    res.setHeader('X-Cache-Key', key);

    // Leader: followers receive the cached body, or undefined when the handler
    // did not produce a cacheable response (they then run the handler themselves).
    let settle;
    const outcome = new Promise((resolve) => {
      settle = resolve;
    });
    inflightMisses(key, () => outcome);
    res.on('finish', () => settle(undefined));
    res.on('close', () => settle(undefined));

    // ── Intercept res.json to store the response (at most once) ───────────────
    const originalJson = res.json.bind(res);
    let handled = false;
    res.json = async (body) => {
      if (!handled) {
        handled = true;
        const ok = res.statusCode >= 200 && res.statusCode < 300;
        if (ok) {
          const resolvedTags = (typeof tags === 'function' ? tags(req) : tags).map((t) =>
            tenantTag(t, req),
          );
          const write = await runCacheOp(
            'setWithTags',
            () => cache.setWithTags(key, body, ttl, resolvedTags),
            req,
          );
          if (!write.ok) {
            log.warn({
              message: 'cache_backend_unavailable',
              operation: 'setWithTags',
              reason: write.reason,
              ...governanceContext(req),
            });
            res.setHeader('X-Cache-Write', 'FAILED');
          }
        }
        settle(ok ? body : undefined);
      }
      return originalJson(body);
    };

    next();
  };
}

function sendHit(res, key, body) {
  res.setHeader('X-Cache', 'HIT');
  res.setHeader('X-Cache-Key', key);
  return res.json(body);
}

// ── Invalidation middleware ───────────────────────────────────────────────────

/**
 * @typedef {Object} InvalidateOptions
 * @property {string[]|(req)=>string[]}  [tags]     — tags to invalidate
 * @property {string[]|(req)=>string[]}  [keys]     — exact keys to invalidate
 * @property {string[]|(req)=>string[]}  [prefixes] — prefix patterns to invalidate
 * @property {'before'|'after'}          [when]     — 'before' (default) or 'after' the handler
 */

/**
 * Middleware that invalidates cache entries before or after a mutating request.
 *
 * @param {InvalidateOptions} [options]
 * @returns {import('express').RequestHandler}
 */
export function invalidateOn(options = {}) {
  const { tags = [], keys = [], prefixes = [], when = 'after' } = options;
  if (when !== 'before' && when !== 'after') {
    throw configError('invalidateOn option "when" must be "before" or "after"');
  }
  assertListOption('invalidateOn', 'tags', tags);
  assertListOption('invalidateOn', 'keys', keys);
  assertListOption('invalidateOn', 'prefixes', prefixes);

  const doInvalidate = async (req) => {
    // Deduplicate so a repeated tag/key/prefix is only invalidated once per request.
    const resolvedTags = unique((typeof tags === 'function' ? tags(req) : tags).map((t) =>
      tenantTag(t, req),
    ));
    const resolvedKeys = unique(typeof keys === 'function' ? keys(req) : keys);
    const resolvedPrefixes = unique(typeof prefixes === 'function' ? prefixes(req) : prefixes);

    const results = await Promise.all([
      resolvedTags.length
        ? runCacheOp('invalidateTags', () => cache.invalidateTags(resolvedTags), req)
        : Promise.resolve({ ok: true }),
      ...resolvedKeys.map((k) => runCacheOp('invalidate', () => cache.invalidate(k), req)),
      ...resolvedPrefixes.map((p) =>
        runCacheOp('invalidatePrefix', () => cache.invalidatePrefix(p), req),
      ),
    ]);
    return results.every((r) => r.ok);
  };

  if (when === 'before') {
    return async (req, _res, next) => {
      await gracefullyDegrade(() => doInvalidate(req), degraded('invalidate', undefined, req));
      next();
    };
  }

  // 'after' — invalidate once the response has been sent (once per request)
  return (req, res, next) => {
    let invalidated = false;
    res.on('finish', () => {
      if (!invalidated && res.statusCode >= 200 && res.statusCode < 300) {
        invalidated = true;
        gracefullyDegrade(() => doInvalidate(req), degraded('invalidate', undefined, req));
      }
    });
    next();
  };
}

function unique(values) {
  return [...new Set(values)];
}

// ── Convenience factories ─────────────────────────────────────────────────────

/** Cache a list endpoint (short TTL, tagged with a collection name). */
export const cacheList = (collection, ttl = TTL.LIST) => cacheResponse({ ttl, tags: [collection] });

/** Cache a detail endpoint (medium TTL, tagged with item + collection). */
export const cacheDetail = (collection, idFn, ttl = TTL.DETAIL) =>
  cacheResponse({
    ttl,
    tags: (req) => [collection, `${collection}:${idFn(req)}`],
  });

/** Invalidate a collection and optionally a specific item. */
export const invalidateCollection = (collection, idFn = null) =>
  invalidateOn({
    tags: (req) => [collection, ...(idFn ? [`${collection}:${idFn(req)}`] : [])],
  });
