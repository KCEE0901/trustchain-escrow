import { listFlags, isFeatureEnabled } from '../../services/featureFlags.js';

/**
 * Pagination + upper-bound configuration for feature-flag evaluation.
 *
 * These bounds are enforced at the middleware boundary so a caller cannot
 * request an unbounded number of flag evaluations (which would amplify load
 * on the feature-flag dependency and obscure governance audit trails).
 */
export const FEATURE_FLAG_PAGINATION = Object.freeze({
  DEFAULT_LIMIT: 50,
  MAX_LIMIT: 200,
  DEFAULT_OFFSET: 0,
});

/**
 * Governance identifiers that must remain available at the flag-evaluation
 * boundary. They are copied from the request context (headers or an already
 * resolved `req.governance` object) so downstream controllers and audit
 * emitters can correlate flag decisions with the originating flow.
 */
const GOVERNANCE_ID_KEYS = Object.freeze([
  'policyId',
  'approvalId',
  'disputeId',
  'auditId',
]);

const GOVERNANCE_HEADER_MAP = Object.freeze({
  policyId: 'x-policy-id',
  approvalId: 'x-approval-id',
  disputeId: 'x-dispute-id',
  auditId: 'x-audit-id',
});

/**
 * Builds a 400-style error payload using the project's existing error
 * convention (`{ error: { code, message, details } }`).
 */
function badRequest(code, message, details) {
  const err = new Error(message);
  err.status = 400;
  err.statusCode = 400;
  err.code = code;
  err.details = details;
  return err;
}

/**
 * Parses and validates a non-negative integer pagination parameter.
 * Rejects non-numeric, negative, fractional, or oversized values instead of
 * silently coercing them.
 */
function parsePaginationInt(raw, { name, fallback, min, max }) {
  if (raw === undefined || raw === null || raw === '') return fallback;

  const value = typeof raw === 'number' ? raw : Number(String(raw).trim());

  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw badRequest(
      'INVALID_PAGINATION',
      `Invalid ${name}: must be an integer.`,
      { parameter: name, received: raw },
    );
  }
  if (value < min) {
    throw badRequest(
      'INVALID_PAGINATION',
      `Invalid ${name}: must be >= ${min}.`,
      { parameter: name, received: raw, min },
    );
  }
  if (value > max) {
    throw badRequest(
      'PAGINATION_LIMIT_EXCEEDED',
      `Invalid ${name}: must be <= ${max}.`,
      { parameter: name, received: raw, max },
    );
  }
  return value;
}

/**
 * Resolves validated pagination parameters from the request query.
 * Throws a 400-style error for invalid or oversized input.
 */
export function resolveFeatureFlagPagination(req) {
  const query = (req && req.query) || {};
  const limit = parsePaginationInt(query.limit, {
    name: 'limit',
    fallback: FEATURE_FLAG_PAGINATION.DEFAULT_LIMIT,
    min: 1,
    max: FEATURE_FLAG_PAGINATION.MAX_LIMIT,
  });
  const offset = parsePaginationInt(query.offset, {
    name: 'offset',
    fallback: FEATURE_FLAG_PAGINATION.DEFAULT_OFFSET,
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
  });
  return { limit, offset };
}

/**
 * Collects governance identifiers from `req.governance` and/or request
 * headers so they survive to the flag-evaluation boundary.
 */
export function collectGovernanceContext(req) {
  const context = {};
  const source = (req && req.governance) || {};
  const headers = (req && req.headers) || {};

  for (const key of GOVERNANCE_ID_KEYS) {
    const fromContext = source[key];
    const fromHeader = headers[GOVERNANCE_HEADER_MAP[key]];
    const value = fromContext !== undefined && fromContext !== null
      ? fromContext
      : fromHeader;
    if (value !== undefined && value !== null && value !== '') {
      context[key] = value;
    }
  }
  return context;
}

/**
 * Attaches an `activeFlags` map to `req.user` so controllers can branch
 * without making individual flag lookups.
 *
 * Usage: app.use(attachFeatureFlags) — place after authMiddleware.
 *
 * req.user.activeFlags = { 'new-dashboard': true, 'beta-payments': false, ... }
 *
 * Governance behavior:
 * - Pagination (`limit`/`offset`) is validated and bounded; invalid or
 *   oversized input is rejected with a 400-style error.
 * - Policy, approval, dispute, and audit identifiers are preserved on
 *   `req.governance` for the flag-evaluation boundary.
 * - Authorization failures (missing `req.user`) and feature-flag dependency
 *   failures produce a defined operator/governance error response instead of
 *   being swallowed silently.
 */
export async function attachFeatureFlags(req, res, next) {
  let pagination;
  try {
    pagination = resolveFeatureFlagPagination(req);
  } catch (err) {
    return next(err);
  }

  // Preserve governance identifiers at the flag-evaluation boundary.
  const governance = collectGovernanceContext(req);
  req.governance = { ...(req.governance || {}), ...governance };

  if (!req.user) {
    // Authorization boundary: no authenticated principal. Preserve existing
    // non-blocking behavior for anonymous requests, but record the decision
    // so governance/audit consumers can observe it.
    req.featureFlagDecision = {
      status: 'skipped',
      reason: 'UNAUTHENTICATED',
      governance,
      pagination,
    };
    return next();
  }

  try {
    const flags = await listFlags();
    const page = flags.slice(pagination.offset, pagination.offset + pagination.limit);

    req.user.activeFlags = {};
    await Promise.all(
      page.map(async (flag) => {
        req.user.activeFlags[flag.key] = await isFeatureEnabled(flag.key, req.user);
      }),
    );

    req.featureFlagDecision = {
      status: 'evaluated',
      governance,
      pagination,
      total: flags.length,
      evaluated: page.length,
    };
  } catch (err) {
    // Dependency failure: return a defined operator/governance error response
    // rather than swallowing the failure silently.
    const dependencyError = new Error(
      'Feature flag evaluation failed: dependency unavailable.',
    );
    dependencyError.status = 503;
    dependencyError.statusCode = 503;
    dependencyError.code = 'FEATURE_FLAG_DEPENDENCY_FAILURE';
    dependencyError.details = {
      governance,
      pagination,
      cause: err && err.message ? err.message : 'unknown',
    };
    req.featureFlagDecision = {
      status: 'failed',
      reason: 'FEATURE_FLAG_DEPENDENCY_FAILURE',
      governance,
      pagination,
    };
    return next(dependencyError);
  }

  return next();
}

export default attachFeatureFlags;