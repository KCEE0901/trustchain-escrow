/**
 * Middleware to attach API version to the request and add it to the response headers.
 * @param {string} version - The version string, e.g. 'v1'
 */
export const versioning = (version) => {
  return (req, res, next) => {
    req.apiVersion = version;
    res.setHeader('X-API-Version', version);
    next();
  };
};

/**
 * Middleware to warn clients about interacting with deprecated (unversioned) endpoints.
 *
 * @deprecated Use the comprehensive deprecation middleware from './deprecation.js' instead.
 * This provides RFC-compliant headers, sunset dates, and better migration guidance.
 *
 * @example
 * // Old way (deprecated)
 * app.use('/api', deprecatedRoute);
 *
 * // New way (recommended)
 * import { deprecateVersion, deprecationPresets } from './deprecation.js';
 * app.use('/api', deprecateVersion(deprecationPresets.legacyUnversioned));
 */
export const deprecatedRoute = (req, res, next) => {
  res.setHeader(
    'Warning',
    '299 - "This version of the API is deprecated and will be removed in the future. Please migrate to /api/v1/"',
  );
  next();
};

/**
 * Trustchain governance identifiers that must be propagated across every
 * dispute evidence boundary (request -> dependency -> response/audit).
 */
export const GOVERNANCE_ID_HEADERS = Object.freeze({
  policy: 'x-trustchain-policy-id',
  approval: 'x-trustchain-approval-id',
  dispute: 'x-trustchain-dispute-id',
  audit: 'x-trustchain-audit-id',
});

/**
 * Explicit, bounded retry/timeout semantics for the dispute evidence path.
 * Values are intentionally conservative: evidence submission is idempotent
 * (keyed by dispute + audit id) so retries are safe, but must stay bounded.
 */
export const DISPUTE_EVIDENCE_RETRY_POLICY = Object.freeze({
  maxAttempts: 3,
  initialDelayMs: 100,
  maxDelayMs: 1000,
  backoffFactor: 2,
  timeoutMs: 5000,
});

/**
 * Error codes surfaced to operators/governance consumers. These follow the
 * existing API error convention (`{ error, code }`) and never drop the
 * governance identifiers that were present on the request.
 */
export const GOVERNANCE_ERROR_CODES = Object.freeze({
  AUTHORIZATION_FAILED: 'TRUSTCHAIN_AUTHORIZATION_FAILED',
  DEPENDENCY_FAILED: 'TRUSTCHAIN_DEPENDENCY_FAILED',
  DEPENDENCY_TIMEOUT: 'TRUSTCHAIN_DEPENDENCY_TIMEOUT',
  INVALID_INPUT: 'TRUSTCHAIN_INVALID_INPUT',
});

const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

/**
 * Extract governance identifiers from the request (headers or body) so they
 * remain available at every boundary. Missing identifiers are reported, not
 * silently invented.
 *
 * @param {import('express').Request} req
 * @returns {{ policyId: string|null, approvalId: string|null, disputeId: string|null, auditId: string|null, missing: string[] }}
 */
export const extractGovernanceIds = (req) => {
  const headerValue = (name) => {
    const raw = req?.headers?.[name];
    return Array.isArray(raw) ? raw[0] : raw;
  };
  const bodyValue = (name) => req?.body?.[name];

  const pick = (headerName, bodyName) => {
    const fromHeader = headerValue(headerName);
    if (isNonEmptyString(fromHeader)) return fromHeader.trim();
    const fromBody = bodyValue(bodyName);
    if (isNonEmptyString(fromBody)) return fromBody.trim();
    return null;
  };

  const policyId = pick(GOVERNANCE_ID_HEADERS.policy, 'policyId');
  const approvalId = pick(GOVERNANCE_ID_HEADERS.approval, 'approvalId');
  const disputeId = pick(GOVERNANCE_ID_HEADERS.dispute, 'disputeId');
  const auditId = pick(GOVERNANCE_ID_HEADERS.audit, 'auditId');

  const missing = [];
  if (!policyId) missing.push('policyId');
  if (!approvalId) missing.push('approvalId');
  if (!disputeId) missing.push('disputeId');
  if (!auditId) missing.push('auditId');

  return { policyId, approvalId, disputeId, auditId, missing };
};

/**
 * Attach governance identifiers to the request and echo them on the response
 * so downstream services, audit logs, and clients can correlate the flow.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{ policyId: string|null, approvalId: string|null, disputeId: string|null, auditId: string|null }} ids
 */
export const attachGovernanceIds = (req, res, ids) => {
  req.governanceIds = { ...ids };
  if (!res || typeof res.setHeader !== 'function') return;
  if (ids.policyId) res.setHeader(GOVERNANCE_ID_HEADERS.policy, ids.policyId);
  if (ids.approvalId) res.setHeader(GOVERNANCE_ID_HEADERS.approval, ids.approvalId);
  if (ids.disputeId) res.setHeader(GOVERNANCE_ID_HEADERS.dispute, ids.disputeId);
  if (ids.auditId) res.setHeader(GOVERNANCE_ID_HEADERS.audit, ids.auditId);
};

/**
 * Build an explicit operator/governance error response. Preserves the
 * existing `{ error, code }` convention and always includes the governance
 * identifiers that were available, so failures are auditable rather than lost.
 *
 * @param {import('express').Response} res
 * @param {number} status
 * @param {string} code
 * @param {string} message
 * @param {object} [governanceIds]
 * @param {object} [details]
 */
export const sendGovernanceError = (res, status, code, message, governanceIds = {}, details = {}) => {
  const payload = {
    error: message,
    code,
    governance: {
      policyId: governanceIds.policyId ?? null,
      approvalId: governanceIds.approvalId ?? null,
      disputeId: governanceIds.disputeId ?? null,
      auditId: governanceIds.auditId ?? null,
    },
    retryable: status === 503 || status === 504,
    ...details,
  };
  if (typeof res.status === 'function') {
    res.status(status);
  } else {
    res.statusCode = status;
  }
  return res.json(payload);
};

/**
 * Run an async dependency call with an explicit timeout. Rejects with a
 * tagged error so callers can distinguish timeouts from other failures.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {number} timeoutMs
 * @returns {Promise<T>}
 */
export const withTimeout = (fn, timeoutMs) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Dependency timed out after ${timeoutMs}ms`);
      err.code = GOVERNANCE_ERROR_CODES.DEPENDENCY_TIMEOUT;
      err.isTimeout = true;
      reject(err);
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });

  return Promise.race([Promise.resolve().then(fn), timeout]).finally(() => {
    clearTimeout(timer);
  });
};

/**
 * Execute a dependency call with bounded retries and a per-attempt timeout.
 * Retries only on timeout/transient failures, never on authorization errors.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {object} [options]
 * @param {number} [options.maxAttempts]
 * @param {number} [options.initialDelayMs]
 * @param {number} [options.maxDelayMs]
 * @param {number} [options.backoffFactor]
 * @param {number} [options.timeoutMs]
 * @param {(err: Error, attempt: number) => boolean} [options.shouldRetry]
 * @returns {Promise<{ result: T, attempts: number }>}
 */
export const withRetry = async (fn, options = {}) => {
  const {
    maxAttempts = DISPUTE_EVIDENCE_RETRY_POLICY.maxAttempts,
    initialDelayMs = DISPUTE_EVIDENCE_RETRY_POLICY.initialDelayMs,
    maxDelayMs = DISPUTE_EVIDENCE_RETRY_POLICY.maxDelayMs,
    backoffFactor = DISPUTE_EVIDENCE_RETRY_POLICY.backoffFactor,
    timeoutMs = DISPUTE_EVIDENCE_RETRY_POLICY.timeoutMs,
    shouldRetry = (err) => Boolean(err && (err.isTimeout || err.retryable)),
  } = options;

  const attempts = Math.max(1, Math.floor(maxAttempts));
  let lastError;
  let delay = initialDelayMs;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const result = await withTimeout(fn, timeoutMs);
      return { result, attempts: attempt };
    } catch (err) {
      lastError = err;
      const isLast = attempt === attempts;
      if (isLast || !shouldRetry(err, attempt)) {
        err.attempts = attempt;
        throw err;
      }
      await new Promise((resolve) => {
        const t = setTimeout(resolve, delay);
        if (typeof t.unref === 'function') t.unref();
      });
      delay = Math.min(maxDelayMs, Math.floor(delay * backoffFactor));
    }
  }

  throw lastError;
};

/**
 * Middleware for the Trustchain dispute evidence path.
 *
 * Responsibilities:
 *  - Propagate policy, approval, dispute, and audit identifiers across boundaries.
 *  - Reject invalid input explicitly (no silent data loss).
 *  - Enforce explicit, bounded retry/timeout semantics for the evidence dependency.
 *  - Return explicit operator/governance error responses on authorization or
 *    dependency failure/timeout, preserving identifiers for audit.
 *
 * @param {object} options
 * @param {(req: import('express').Request) => Promise<any>} [options.authorize]
 * @param {(req: import('express').Request) => Promise<any>} [options.submitEvidence]
 * @param {object} [options.retryPolicy]
 * @param {boolean} [options.requireAllIds]
 * @returns {import('express').RequestHandler}
 */
export const disputeEvidenceGovernance = (options = {}) => {
  const {
    authorize,
    submitEvidence,
    retryPolicy = {},
    requireAllIds = true,
  } = options;

  const policy = { ...DISPUTE_EVIDENCE_RETRY_POLICY, ...retryPolicy };

  return async (req, res, next) => {
    const ids = extractGovernanceIds(req);
    attachGovernanceIds(req, res, ids);

    if (requireAllIds && ids.missing.length > 0) {
      return sendGovernanceError(
        res,
        400,
        GOVERNANCE_ERROR_CODES.INVALID_INPUT,
        `Missing required governance identifiers: ${ids.missing.join(', ')}`,
        ids,
        { missing: ids.missing },
      );
    }

    if (typeof authorize === 'function') {
      try {
        const decision = await withTimeout(() => authorize(req), policy.timeoutMs);
        if (decision === false || (decision && decision.authorized === false)) {
          return sendGovernanceError(
            res,
            403,
            GOVERNANCE_ERROR_CODES.AUTHORIZATION_FAILED,
            'Trustchain governance authorization denied for dispute evidence submission',
            ids,
            { reason: decision?.reason ?? 'not_authorized' },
          );
        }
      } catch (err) {
        if (err && err.isTimeout) {
          return sendGovernanceError(
            res,
            504,
            GOVERNANCE_ERROR_CODES.DEPENDENCY_TIMEOUT,
            'Authorization dependency timed out while evaluating dispute evidence request',
            ids,
            { attempts: 1, timeoutMs: policy.timeoutMs },
          );
        }
        return sendGovernanceError(
          res,
          503,
          GOVERNANCE_ERROR_CODES.DEPENDENCY_FAILED,
          'Authorization dependency failed while evaluating dispute evidence request',
          ids,
          { reason: err?.message ?? 'authorization_dependency_failed' },
        );
      }
    }

    if (typeof submitEvidence === 'function') {
      try {
        const { result, attempts } = await withRetry(() => submitEvidence(req), policy);
        req.disputeEvidenceResult = result;
        req.disputeEvidenceAttempts = attempts;
        if (res && typeof res.setHeader === 'function') {
          res.setHeader('X-Trustchain-Retry-Attempts', String(attempts));
        }
      } catch (err) {
        if (err && err.isTimeout) {
          return sendGovernanceError(
            res,
            504,
            GOVERNANCE_ERROR_CODES.DEPENDENCY_TIMEOUT,
            'Dispute evidence dependency timed out after bounded retries',
            ids,
            { attempts: err.attempts ?? policy.maxAttempts, timeoutMs: policy.timeoutMs },
          );
        }
        return sendGovernanceError(
          res,
          503,
          GOVERNANCE_ERROR_CODES.DEPENDENCY_FAILED,
          'Dispute evidence dependency failed after bounded retries',
          ids,
          { attempts: err?.attempts ?? policy.maxAttempts, reason: err?.message ?? 'dependency_failed' },
        );
      }
    }

    return next();
  };
};

export default {
  versioning,
  deprecatedRoute,
  GOVERNANCE_ID_HEADERS,
  DISPUTE_EVIDENCE_RETRY_POLICY,
  GOVERNANCE_ERROR_CODES,
  extractGovernanceIds,
  attachGovernanceIds,
  sendGovernanceError,
  withTimeout,
  withRetry,
  disputeEvidenceGovernance,
};