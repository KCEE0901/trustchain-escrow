/**
 * responseEnvelope.js
 *
 * Wraps every JSON response produced by API routes into a consistent envelope:
 *
 *   Success  →  { data: <original body>, meta: { requestId, timestamp, version } }
 *   Error    →  { error: { code, message, ...extras } }
 *
 * Routes that already emit a top-level `error` key are treated as error
 * responses and are re-wrapped to ensure code/message fields are always
 * present. Routes that omit `data` in their success body are wrapped as-is
 * so existing callers don't need to change at once — they simply gain the
 * `meta` field.
 *
 * Usage (mount before route handlers):
 *   router.use(responseEnvelope);
 *
 * ── Cache invalidation rules (arbitration / governance decision path) ──────
 *
 * Governance and arbitration responses are decision records: they carry
 * dispute, approval, policy, and audit identifiers that must never be served
 * stale to an operator or auditor. The rules below are enforced here so that
 * every route on the arbitration decision path inherits them:
 *
 *   1. Any response (success OR error) that carries a dispute, approval,
 *      policy, or audit identifier — whether supplied on the request
 *      (`req.governance`, `req.params`, `req.query`, `req.body`, or the
 *      `x-*` governance headers) or present in the response body — MUST be
 *      marked `Cache-Control: no-store` and MUST NOT be served from cache.
 *   2. Any non-2xx response on the governance path (rejection, authorization
 *      failure, dependency failure) MUST be marked `Cache-Control: no-store`,
 *      even when no identifier is present, so a failed decision is never
 *      cached and replayed as a success.
 *   3. Only plain, identifier-free 2xx governance reads may be cached, and
 *      even then only by explicit downstream policy; this middleware never
 *      adds a cacheable directive to a governance response.
 *   4. Identifiers are propagated into `meta.governance` (success) or
 *      `error.governance` (error) so they survive wrapping, including when
 *      the original body is malformed or a dependency failed. Identifiers are
 *      never dropped silently.
 */

const API_VERSION = process.env.API_VERSION || 'v1';

// Governance identifiers that make a response non-cacheable and must be
// preserved across the envelope boundary.
const GOVERNANCE_ID_KEYS = [
  'policyId',
  'approvalId',
  'disputeId',
  'auditId',
  'arbitrationId',
  'decisionId',
];

// Request headers that may carry governance identifiers.
const GOVERNANCE_HEADERS = {
  'x-policy-id': 'policyId',
  'x-approval-id': 'approvalId',
  'x-dispute-id': 'disputeId',
  'x-audit-id': 'auditId',
  'x-arbitration-id': 'arbitrationId',
  'x-decision-id': 'decisionId',
};

/**
 * Collects governance identifiers from a plain object, ignoring empty values.
 */
function pickGovernanceIds(source) {
  const found = {};
  if (!source || typeof source !== 'object') return found;
  for (const key of GOVERNANCE_ID_KEYS) {
    const value = source[key];
    if (value !== undefined && value !== null && value !== '') {
      found[key] = value;
    }
  }
  return found;
}

/**
 * Merges governance identifiers from the request (body, params, query,
 * `req.governance`, and governance headers) and the response body. Later
 * sources only fill keys that are still missing so the most specific
 * (response body) value wins.
 */
function collectGovernanceContext(req, body) {
  const sources = [
    req?.governance,
    req?.params,
    req?.query,
    req?.body,
    body,
    body?.error,
    body?.data,
  ];

  const merged = {};
  for (const source of sources) {
    const ids = pickGovernanceIds(source);
    for (const [key, value] of Object.entries(ids)) {
      if (merged[key] === undefined) merged[key] = value;
    }
  }

  const headers = req?.headers;
  if (headers && typeof headers === 'object') {
    for (const [header, key] of Object.entries(GOVERNANCE_HEADERS)) {
      const value = headers[header];
      if (value !== undefined && value !== null && value !== '' && merged[key] === undefined) {
        merged[key] = value;
      }
    }
  }

  return merged;
}

/**
 * Marks the response as non-cacheable. Uses `setHeader` when available and
 * falls back to mutating `res` so partial mocks in tests still work.
 */
function markNoStore(res) {
  const value = 'no-store';
  if (typeof res.setHeader === 'function') {
    res.setHeader('Cache-Control', value);
  } else if (res.headers && typeof res.headers === 'object') {
    res.headers['Cache-Control'] = value;
  } else {
    res.headers = { 'Cache-Control': value };
  }
}
const PAGINATION_KEYS = [
  'page',
  'limit',
  'total',
  'totalPages',
  'hasNextPage',
  'hasPreviousPage',
  'nextCursor',
];

/**
 * Patches `res.json` so that the body is re-shaped before it is written to
 * the socket. The patch is applied per-request to avoid global state.
 */
export function responseEnvelope(req, res, next) {
  const originalJson = res.json.bind(res);

  res.json = function wrappedJson(body) {
    // Only transform plain objects — leave arrays and primitives untouched.
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return originalJson(body);
    }

    // Already enveloped by a nested call — don't double-wrap.
    if ('data' in body && 'meta' in body) {
      return originalJson(body);
    }

    const statusCode = res.statusCode || 200;

    // Governance context is resolved before branching so identifiers are
    // preserved on both success and error paths (including dependency
    // failures where the body may be sparse or malformed).
    const governance = collectGovernanceContext(req, body);
    const hasGovernanceIds = Object.keys(governance).length > 0;
    const isGovernanceResponse = hasGovernanceIds || statusCode >= 400;

    // Error response: top-level `error` key or a 4xx/5xx status.
    if ('error' in body || statusCode >= 400) {
      const raw = body.error ?? body;
      const enveloped = {
        error: {
          code: raw?.code ?? (statusCode >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR'),
          message: raw?.message ?? (typeof raw === 'string' ? raw : 'An error occurred'),
          ...(raw && typeof raw === 'object' && !('code' in raw) ? {} : {}),
        },
      };
      // Forward any extra fields from the original error object.
      if (raw && typeof raw === 'object') {
        const { code: _c, message: _m, ...rest } = raw;
        if (Object.keys(rest).length > 0) {
          Object.assign(enveloped.error, rest);
        }
      }
      // Preserve governance identifiers on the error envelope so rejection,
      // authorization, and dependency-failure responses remain auditable.
      if (hasGovernanceIds) {
        enveloped.error.governance = governance;
      }
      if (isGovernanceResponse) {
        markNoStore(res);
      }
      return originalJson(enveloped);
    }

    // Success response.
    const enveloped = {
      data: 'data' in body ? body.data : body,
      meta: {
        requestId: req.id ?? req.headers['x-request-id'] ?? null,
        timestamp: new Date().toISOString(),
        version: API_VERSION,
      },
    };

    // Preserve pagination fields from list responses shaped { data, page, limit, ... }.
    if ('data' in body) {
      const pagination = {};
      for (const key of PAGINATION_KEYS) {
        if (key in body) pagination[key] = body[key];
      }
      if (Object.keys(pagination).length > 0) enveloped.meta.pagination = pagination;
    }

    // Propagate governance identifiers into meta and forbid caching of any
    // response that carries them (see cache invalidation rules above).
    if (hasGovernanceIds) {
      enveloped.meta.governance = governance;
      markNoStore(res);
    }

    return originalJson(enveloped);
  };

  next();
}

export default responseEnvelope;
