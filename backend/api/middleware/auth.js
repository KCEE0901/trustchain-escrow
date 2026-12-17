/**
 * Auth Middleware
 *
 * Validates Bearer JWT and checks jti against the session store.
 * Attaches req.user = { address, jti } on success.
 *
 * All authentication failures return the standard error envelope:
 *   { error: { code, message, ...governanceIdentifiers } }
 *
 * Governance identifiers (policyId, approvalId, disputeId, auditId) are
 * extracted from req.headers / req.context and attached both to error
 * responses and to req.governanceContext for downstream handlers.
 */

import jwt from 'jsonwebtoken';
import sessionService from '../../services/sessionService.js';
import { JWT_SECRET, JWT_ALGORITHM } from '../../config/secrets.js';

const GOVERNANCE_ID_KEYS = ['policyId', 'approvalId', 'disputeId', 'auditId'];

/**
 * Extract governance identifiers from request headers and context.
 * Header form: x-policy-id, x-approval-id, x-dispute-id, x-audit-id.
 * Context form: req.context.policyId, etc.
 *
 * @param {object} req - Express request
 * @returns {object} map of present governance identifiers
 */
export function extractGovernanceContext(req) {
  const ctx = {};
  const headers = req?.headers ?? {};
  const context = req?.context ?? {};

  for (const key of GOVERNANCE_ID_KEYS) {
    const headerName = `x-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    const value = headers[headerName] ?? context[key];
    if (value !== undefined && value !== null && value !== '') {
      ctx[key] = value;
    }
  }
  return ctx;
}

/**
 * Build the standard error envelope, including governance identifiers.
 *
 * @param {string} code - machine-readable error code
 * @param {string} message - human-readable message
 * @param {object} governanceContext - extracted governance identifiers
 * @returns {{ error: object }}
 */
function errorEnvelope(code, message, governanceContext) {
  return { error: { code, message, ...governanceContext } };
}

export default async function authMiddleware(req, res, next) {
  const governanceContext = extractGovernanceContext(req);
  req.governanceContext = governanceContext;

  if (req.isAdmin) {
    req.user = req.user ?? { address: req.adminId ?? 'admin' };
    return next();
  }

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res
      .status(401)
      .json(errorEnvelope('AUTHENTICATION_REQUIRED', 'Authentication required', governanceContext));
  }

  let payload;
  try {
    payload = jwt.verify(authHeader.slice(7), JWT_SECRET, { algorithms: [JWT_ALGORITHM] });
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json(errorEnvelope('TOKEN_EXPIRED', 'Token expired', governanceContext));
    }
    return res.status(401).json(errorEnvelope('INVALID_TOKEN', 'Invalid token', governanceContext));
  }

  if (payload.jti) {
    let valid;
    try {
      valid = await sessionService.isSessionValid(payload.jti);
    } catch (err) {
      // Session store unavailable: distinguish dependency failure from invalid token.
      return res
        .status(503)
        .json(
          errorEnvelope(
            'AUTH_DEPENDENCY_UNAVAILABLE',
            'Session store unavailable. Please retry; if the issue persists, contact an operator with the governance identifiers.',
            governanceContext
          )
        );
    }
    if (!valid) {
      return res
        .status(401)
        .json(
          errorEnvelope(
            'SESSION_REVOKED',
            'Session revoked or expired. Please log in again.',
            governanceContext
          )
        );
    }
  }

  req.user = { address: payload.address, jti: payload.jti };
  next();
}