/**
 * Role Guard Middleware — Granular RBAC
 *
 * Defines four platform roles and a permission map that binds each
 * role to the actions it may perform. Use checkPermission() to protect
 * individual routes.
 *
 * Usage:
 *   import { checkPermission } from '../middleware/roleGuard.js';
 *   router.post('/disputes/:id/resolve', auth, checkPermission('Arbitrator', 'resolve_dispute'), handler);
 *
 * Roles are read from req.user.roles (array). A user satisfies a
 * permission check if ANY of their roles grants the required action.
 * Admin implicitly satisfies every permission.
 */

import { createModuleLogger } from '../../config/logger.js';
import { idempotencyMiddleware } from '../../lib/idempotency.js';

const log = createModuleLogger('roleGuard');

const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT']);

/**
 * Extract Trustchain governance context identifiers from the request so they
 * are preserved across idempotency scoping and logs.
 * @param {import('express').Request} req
 */
function extractGovernanceContext(req) {
  return {
    policyId: req.policyId ?? req.params?.policyId ?? req.body?.policyId ?? null,
    approvalId: req.approvalId ?? req.params?.approvalId ?? req.body?.approvalId ?? null,
    disputeId: req.disputeId ?? req.params?.disputeId ?? req.body?.disputeId ?? null,
    auditId: req.auditId ?? req.params?.auditId ?? req.body?.auditId ?? null,
  };
}

/**
 * Resolve the idempotency key from the request headers. Returns null when no
 * key is present; throws on malformed input so the caller can fail closed
 * instead of silently dropping the key.
 * @param {import('express').Request} req
 */
function resolveIdempotencyKey(req) {
  const raw = req.headers?.['idempotency-key'];
  if (raw === undefined || raw === null) return null;
  const key = Array.isArray(raw) ? raw[0] : String(raw);
  const trimmed = key.trim();
  if (!trimmed || trimmed.length > 255) {
    const err = new Error('Invalid Idempotency-Key header.');
    err.code = 'INVALID_IDEMPOTENCY_KEY';
    throw err;
  }
  return trimmed;
}
=======

// ── Role definitions ──────────────────────────────────────────────────────────

export const ROLES = Object.freeze({
  CLIENT: 'Client',
  FREELANCER: 'Freelancer',
  ARBITRATOR: 'Arbitrator',
  ADMIN: 'Admin',
});

/**
 * Permission map: role → Set of allowed action strings.
 * Extend this map as new actions are introduced.
 */
const PERMISSIONS = {
  [ROLES.CLIENT]: new Set([
    'create_escrow',
    'cancel_escrow',
    'approve_milestone',
    'raise_dispute',
    'view_own_escrow',
  ]),
  [ROLES.FREELANCER]: new Set(['submit_milestone', 'raise_dispute', 'view_own_escrow']),
  [ROLES.ARBITRATOR]: new Set(['resolve_dispute', 'view_dispute', 'view_own_escrow']),
  [ROLES.ADMIN]: new Set([
    // Admin is handled as a wildcard below — this set is for documentation only
    '*',
  ]),
};

/**
 * Returns true if the given role is permitted to perform the action.
 * @param {string} role
 * @param {string} action
 */
export function roleCanPerform(role, action) {
  if (role === ROLES.ADMIN) return true;
  return PERMISSIONS[role]?.has(action) ?? false;
}

/**
 * Returns true if any of the user's roles permits the action.
 * @param {string[]} roles
 * @param {string}   action
 */
export function hasPermission(roles, action) {
  return Array.isArray(roles) && roles.some((r) => roleCanPerform(r, action));
}

// ── Middleware factory ────────────────────────────────────────────────────────

/**
 * Express middleware that enforces role-based access control.
 *
 * Requires auth middleware to have already populated req.user.
 * req.user.roles must be a string[] of role names.
 *
 * @param {string} requiredRole — the minimum role category for this endpoint
 * @param {string} action       — the specific action being guarded
 */
export function checkPermission(requiredRole, action) {
  return (req, res, next) => {
    const user = req.user;
    const roles = user?.roles ?? (user?.role ? [user.role] : []);

    if (!user || roles.length === 0) {
      log.warn({ message: 'rbac_no_roles', action, requiredRole, path: req.path });
      return res.status(403).json({ error: 'Forbidden: no roles assigned.' });
    }

    // Check that the user holds the required role (or Admin)
    const holdsRole = roles.includes(requiredRole) || roles.includes(ROLES.ADMIN);
    if (!holdsRole) {
      log.warn({
        message: 'rbac_role_missing',
        action,
        requiredRole,
        userRoles: roles,
        address: user.address,
        path: req.path,
      });
      return res.status(403).json({ error: `Forbidden: requires ${requiredRole} role.` });
    }

    // Check that the role permits the specific action
    if (!hasPermission(roles, action)) {
      log.warn({
        message: 'rbac_action_denied',
        action,
        requiredRole,
        userRoles: roles,
        address: user.address,
        path: req.path,
      });
      return res.status(403).json({ error: `Forbidden: action '${action}' not permitted.` });
    }

    // Admin threshold path: mutating requests carrying an Idempotency-Key are
    // delegated to the shared idempotency middleware so safe retries replay the
    // prior response and conflicting payloads return the standard envelopes.
    const isMutating = MUTATING_METHODS.has(String(req.method || '').toUpperCase());
    if (isMutating) {
      let idempotencyKey;
      try {
        idempotencyKey = resolveIdempotencyKey(req);
      } catch (err) {
        log.warn({
          message: 'rbac_idempotency_key_invalid',
          action,
          requiredRole,
          address: user.address,
          path: req.path,
          ...extractGovernanceContext(req),
        });
        return res.status(400).json({
          error: 'Bad Request: invalid Idempotency-Key header.',
          code: 'INVALID_IDEMPOTENCY_KEY',
        });
      }

      if (idempotencyKey) {
        const governanceContext = extractGovernanceContext(req);
        req.idempotencyContext = { ...(req.idempotencyContext || {}), ...governanceContext };
        log.info({
          message: 'rbac_idempotency_delegated',
          action,
          requiredRole,
          address: user.address,
          path: req.path,
          ...governanceContext,
        });

        try {
          const delegate = idempotencyMiddleware({
            scope: `roleGuard:${action}`,
            context: governanceContext,
          });
          return delegate(req, res, next);
        } catch (err) {
          log.error({
            message: 'rbac_idempotency_dependency_failed',
            action,
            requiredRole,
            address: user.address,
            path: req.path,
            error: err?.message,
            ...governanceContext,
          });
          return res.status(503).json({
            error: 'Service Unavailable: idempotency dependency failed.',
            code: 'IDEMPOTENCY_DEPENDENCY_FAILED',
          });
        }
      }
    }

    return next();
  };
}

export default { checkPermission, hasPermission, roleCanPerform, ROLES };
