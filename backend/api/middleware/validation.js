import { validationResult, query, param, body } from 'express-validator';

/** Maximum unsigned 64-bit integer (inclusive) for on-chain / DB escrow identifiers. */
const U64_MAX = 18446744073709551615n;

/**
 * Governance identifiers that must remain available at every API boundary so that
 * policy, approval, dispute, and audit context is never lost when a request is
 * rejected or a dependency fails.
 */
export const GOVERNANCE_ID_FIELDS = Object.freeze([
  'policyId',
  'approvalId',
  'disputeId',
  'auditId',
]);

/**
 * Extracts governance identifiers from the request (params, query, body, or an
 * already-populated `req.governanceContext`) without mutating the source objects.
 *
 * @param {import('express').Request} req
 * @returns {{ policyId: string|null, approvalId: string|null, disputeId: string|null, auditId: string|null }}
 */
export function extractGovernanceIds(req) {
  const existing = (req && req.governanceContext) || {};
  const sources = [req && req.params, req && req.query, req && req.body, existing];
  const ids = {};
  for (const field of GOVERNANCE_ID_FIELDS) {
    let value = null;
    for (const source of sources) {
      if (source && source[field] !== undefined && source[field] !== null && source[field] !== '') {
        value = String(source[field]);
        break;
      }
    }
    ids[field] = value;
  }
  return ids;
}

/**
 * Attaches governance identifiers to the request context (idempotent) so downstream
 * handlers and telemetry can always reference policy/approval/dispute/audit context.
 *
 * @param {import('express').Request} req
 * @returns {{ policyId: string|null, approvalId: string|null, disputeId: string|null, auditId: string|null }}
 */
export function attachGovernanceContext(req) {
  const ids = extractGovernanceIds(req);
  req.governanceContext = { ...(req.governanceContext || {}), ...ids };
  return req.governanceContext;
}

/**
 * Emits structured failure telemetry for validation or dependency failures.
 * Telemetry emission must never throw or mask the original failure.
 *
 * @param {import('express').Request} req
 * @param {object} payload
 */
export function emitValidationFailureTelemetry(req, payload) {
  try {
    const logger = req && req.app && req.app.locals && req.app.locals.logger;
    const record = {
      event: 'trustchain.validation.failure',
      timestamp: new Date().toISOString(),
      method: req && req.method,
      path: req && (req.originalUrl || req.url),
      ...payload,
    };
    if (logger && typeof logger.warn === 'function') {
      logger.warn(record);
    } else if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn(JSON.stringify(record));
    }
  } catch {
    // Telemetry must never break the request path.
  }
}

/**
 * Runs express-validator chains and, on failure, responds with HTTP 400 and a stable JSON body.
 *
 * Response shape:
 * `{ error: 'Validation failed', details: [{ field, message, location }] }`
 *
 * Governance behavior:
 * - Policy, approval, dispute, and audit identifiers are attached to `req.governanceContext`
 *   before validation runs and preserved on both success and failure paths.
 * - Validation failures emit structured telemetry carrying those identifiers.
 * - Dependency failures (e.g. a validator chain throwing) are surfaced as an explicit
 *   governance error response (HTTP 503) using the same `{ error, details }` convention,
 *   with telemetry emitted and no silent data loss.
 *
 * @param {import('express-validator').ValidationChain[]} chains
 * @returns {import('express').RequestHandler}
 */
export function validate(chains) {
  return async (req, res, next) => {
    const governanceContext = attachGovernanceContext(req);

    try {
      await Promise.all(chains.map((c) => c.run(req)));
    } catch (err) {
      emitValidationFailureTelemetry(req, {
        reason: 'dependency_failure',
        error: err && err.message ? err.message : String(err),
        governanceContext,
      });
      return res.status(503).json({
        error: 'Validation dependency unavailable',
        details: [
          {
            field: 'dependency',
            message: 'Request validation could not be completed; retry after the dependency recovers',
            location: 'middleware',
          },
        ],
        governanceContext,
      });
    }

    const result = validationResult(req);
    if (result.isEmpty()) {
      return next();
    }
    const details = result.array({ onlyFirstError: false }).map((e) => ({
      field: e.path,
      message: e.msg,
      location: e.location,
    }));
    emitValidationFailureTelemetry(req, {
      reason: 'invalid_input',
      details,
      governanceContext,
    });
    return res.status(400).json({
      error: 'Validation failed',
      details,
    });
  };
}

// ── Dispute API schemas (express-validator chains) ───────────────────────────

/**
 * GET /api/disputes — query parameters
 *
 * | Field  | Required | Type    | Rules                          |
 * |--------|----------|---------|--------------------------------|
 * | page   | no       | integer | 1 ≤ page ≤ 1_000_000           |
 * | limit  | no       | integer | 1 ≤ limit ≤ 100                |
 *
 * Omitted or empty (falsy) values fall through to controller defaults.
 */
export const disputeListQueryRules = [
  query('page')
    .optional({ values: 'falsy' })
    .isInt({ min: 1, max: 1_000_000 })
    .withMessage('page must be an integer between 1 and 1000000'),
  query('limit')
    .optional({ values: 'falsy' })
    .isInt({ min: 1, max: 100 })
    .withMessage('limit must be an integer between 1 and 100'),
];

/**
 * GET /api/disputes/:escrowId — route parameter
 *
 * | Field     | Required | Type   | Rules                                                |
 * |-----------|----------|--------|------------------------------------------------------|
 * | escrowId  | yes      | string | Decimal digits only, 1 ≤ value ≤ 2^64−1, length ≤ 20 |
 */
export const disputeEscrowIdParamRules = [
  param('escrowId')
    .trim()
    .notEmpty()
    .withMessage('escrowId is required')
    .matches(/^[0-9]+$/)
    .withMessage('escrowId must be a non-negative decimal string')
    .isLength({ min: 1, max: 20 })
    .withMessage('escrowId must be between 1 and 20 digits')
    .custom((value) => {
      try {
        const n = BigInt(value);
        if (n < 1n || n > U64_MAX) {
          throw new Error('out of range');
        }
        return true;
      } catch {
        throw new Error('escrowId must be a valid escrow identifier');
      }
    }),
];

// ── Search API schemas ────────────────────────────────────────────────────────

const SEARCH_MAX_Q_LENGTH = 200;

/**
 * GET /api/search — query parameters
 *
 * | Field  | Required | Type    | Rules                             |
 * |--------|----------|---------|-----------------------------------|
 * | q      | no       | string  | max 200 chars, stripped of control chars |
 * | limit  | no       | integer | 1 ≤ limit ≤ 100                   |
 * | from   | no       | integer | 0 ≤ from                          |
 */
export const searchQueryRules = [
  query('q')
    .optional({ values: 'falsy' })
    .isString()
    .withMessage('q must be a string')
    .isLength({ max: SEARCH_MAX_Q_LENGTH })
    .withMessage(`q must not exceed ${SEARCH_MAX_Q_LENGTH} characters`)
    // Strip ASCII control characters (U+0000–U+001F and DEL) that could
    // pollute log output or corrupt Elasticsearch query strings.
    // eslint-disable-next-line no-control-regex
    .customSanitizer((v) => v.replace(/[\x00-\x1F\x7F]/g, '')),
  query('limit')
    .optional({ values: 'falsy' })
    .isInt({ min: 1, max: 100 })
    .withMessage('limit must be an integer between 1 and 100'),
  query('from')
    .optional({ values: 'falsy' })
    .isInt({ min: 0 })
    .withMessage('from must be a non-negative integer'),
];

// ── Webhook API schemas ───────────────────────────────────────────────────────

/**
 * POST /api/webhooks/subscribe — request body
 *
 * | Field      | Required | Type     | Rules                         |
 * |------------|----------|----------|-------------------------------|
 * | url        | yes      | string   | valid HTTPS URL               |
 * | eventTypes | yes      | string[] | non-empty, max 20 items       |
 */
export const webhookSubscribeRules = [
  body('url')
    .notEmpty()
    .withMessage('url is required')
    .isURL({ protocols: ['https'], require_protocol: true })
    .withMessage('url must be a valid HTTPS URL'),
  body('eventTypes')
    .isArray({ min: 1, max: 20 })
    .withMessage('eventTypes must be a non-empty array with at most 20 entries'),
  body('eventTypes.*').isString().withMessage('each eventType must be a string'),
];

// ── Trustchain governance / policy-approval schemas ───────────────────────────

const GOVERNANCE_ID_MAX_LENGTH = 128;

/**
 * Shared rule for governance identifiers (policyId, approvalId, disputeId, auditId).
 * Identifiers are optional at the boundary but, when present, must be non-empty
 * strings of bounded length so they can be safely carried into audit records.
 *
 * @param {'body'|'query'|'param'} location
 * @param {string} field
 */
function governanceIdRule(location, field) {
  const chain = location === 'query' ? query(field) : location === 'param' ? param(field) : body(field);
  return chain
    .optional({ values: 'falsy' })
    .isString()
    .withMessage(`${field} must be a string`)
    .trim()
    .isLength({ min: 1, max: GOVERNANCE_ID_MAX_LENGTH })
    .withMessage(`${field} must be between 1 and ${GOVERNANCE_ID_MAX_LENGTH} characters`);
}

/**
 * POST /api/governance/policy-approvals — request body
 *
 * | Field       | Required | Type   | Rules                                   |
 * |-------------|----------|--------|-----------------------------------------|
 * | policyId    | yes      | string | 1–128 chars                             |
 * | approvalId  | no       | string | 1–128 chars                             |
 * | disputeId   | no       | string | 1–128 chars                             |
 * | auditId     | no       | string | 1–128 chars                             |
 * | decision    | yes      | string | one of approve | reject | escalate     |
 * | rationale   | no       | string | max 1000 chars                          |
 *
 * Governance identifiers are attached to `req.governanceContext` by `validate`.
 */
export const policyApprovalRules = [
  governanceIdRule('body', 'policyId').notEmpty().withMessage('policyId is required'),
  governanceIdRule('body', 'approvalId'),
  governanceIdRule('body', 'disputeId'),
  governanceIdRule('body', 'auditId'),
  body('decision')
    .notEmpty()
    .withMessage('decision is required')
    .isIn(['approve', 'reject', 'escalate'])
    .withMessage('decision must be one of: approve, reject, escalate'),
  body('rationale')
    .optional({ values: 'falsy' })
    .isString()
    .withMessage('rationale must be a string')
    .isLength({ max: 1000 })
    .withMessage('rationale must not exceed 1000 characters'),
];

/**
 * GET /api/governance/policy-approvals/:approvalId — route parameter
 *
 * | Field      | Required | Type   | Rules       |
 * |------------|----------|--------|-------------|
 * | approvalId | yes      | string | 1–128 chars |
 */
export const policyApprovalParamRules = [
  governanceIdRule('param', 'approvalId').notEmpty().withMessage('approvalId is required'),
];
