/**
 * Audit Middleware
 *
 * Automatically logs authentication events and HTTP state-change requests
 * (POST / PATCH / PUT / DELETE) after the response is sent.
 *
 * Usage:
 *   import auditMiddleware from '../middleware/audit.js';
 *   app.use(auditMiddleware);
 *
 * @module middleware/audit
 */

import auditService, { AuditCategory, AuditAction } from '../../services/auditService.js';
import { checkIdempotency, storeIdempotency } from '../../lib/idempotency.js';

// Governance identifiers preserved across the middleware boundary.
const GOVERNANCE_ID_KEYS = ['policyId', 'approvalId', 'disputeId', 'auditId'];

// Admin threshold path pattern (governance operations).
const ADMIN_THRESHOLD_PATTERN = /\/api\/admin\/threshold/;

// Map route patterns to audit metadata so we can enrich log entries.
const ROUTE_MAP = [
  // Auth-like events inferred from path
  {
    method: 'POST',
    pattern: /\/api\/users\/login/,
    category: AuditCategory.AUTH,
    action: AuditAction.LOGIN,
  },
  {
    method: 'POST',
    pattern: /\/api\/users\/logout/,
    category: AuditCategory.AUTH,
    action: AuditAction.LOGOUT,
  },
  // Escrow
  {
    method: 'POST',
    pattern: /\/api\/escrows$/,
    category: AuditCategory.ESCROW,
    action: AuditAction.CREATE_ESCROW,
  },
  {
    method: 'PATCH',
    pattern: /\/api\/escrows\/[^/]+\/cancel/,
    category: AuditCategory.ESCROW,
    action: AuditAction.CANCEL_ESCROW,
  },
  // Milestones
  {
    method: 'POST',
    pattern: /\/api\/escrows\/[^/]+\/milestones$/,
    category: AuditCategory.MILESTONE,
    action: AuditAction.ADD_MILESTONE,
  },
  {
    method: 'POST',
    pattern: /\/milestones\/[^/]+\/submit/,
    category: AuditCategory.MILESTONE,
    action: AuditAction.SUBMIT_MILESTONE,
  },
  {
    method: 'POST',
    pattern: /\/milestones\/[^/]+\/approve/,
    category: AuditCategory.MILESTONE,
    action: AuditAction.APPROVE_MILESTONE,
  },
  {
    method: 'POST',
    pattern: /\/milestones\/[^/]+\/reject/,
    category: AuditCategory.MILESTONE,
    action: AuditAction.REJECT_MILESTONE,
  },
  // Disputes
  {
    method: 'POST',
    pattern: /\/api\/disputes$/,
    category: AuditCategory.DISPUTE,
    action: AuditAction.RAISE_DISPUTE,
  },
  {
    method: 'POST',
    pattern: /\/api\/disputes\/[^/]+\/resolve/,
    category: AuditCategory.DISPUTE,
    action: AuditAction.RESOLVE_DISPUTE,
  },
  // Admin
  {
    method: 'POST',
    pattern: /\/api\/admin\/threshold/,
    category: AuditCategory.ADMIN,
    action: AuditAction.UPDATE_SETTINGS,
  },
  {
    method: 'POST',
    pattern: /\/api\/admin\/users\/[^/]+\/suspend/,
    category: AuditCategory.ADMIN,
    action: AuditAction.SUSPEND_USER,
  },
  {
    method: 'POST',
    pattern: /\/api\/admin\/users\/[^/]+\/ban/,
    category: AuditCategory.ADMIN,
    action: AuditAction.BAN_USER,
  },
  {
    method: 'PATCH',
    pattern: /\/api\/admin\/settings/,
    category: AuditCategory.ADMIN,
    action: AuditAction.UPDATE_SETTINGS,
  },
  // Payments
  {
    method: 'POST',
    pattern: /\/api\/payments\/checkout/,
    category: AuditCategory.PAYMENT,
    action: AuditAction.PAYMENT_INITIATED,
  },
  {
    method: 'POST',
    pattern: /\/api\/payments\/[^/]+\/refund/,
    category: AuditCategory.PAYMENT,
    action: AuditAction.PAYMENT_REFUNDED,
  },
  // KYC
  {
    method: 'POST',
    pattern: /\/api\/kyc\/init/,
    category: AuditCategory.KYC,
    action: AuditAction.KYC_SUBMITTED,
  },
];

/**
 * Derive the actor from the request.
 * Extend this when JWT auth is added — read req.user.address instead.
 */
function resolveActor(req) {
  // Admin routes use the API key header; treat as "admin"
  if (req.headers['x-admin-api-key']) return 'admin';
  // Stellar address passed as a body or param field
  return req.body?.address || req.params?.address || 'anonymous';
}

/**
 * Extract a resource identifier from the request.
 */
function resolveResourceId(req) {
  return (
    req.params?.id || req.params?.address || req.params?.escrowId || req.body?.escrowId || null
  );
}

/**
 * Extract governance identifiers (policy, approval, dispute, audit) from
 * headers, query, or body so they survive the middleware boundary.
 */
function resolveGovernanceIds(req) {
  const ids = {};
  for (const key of GOVERNANCE_ID_KEYS) {
    const headerKey = `x-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    const value =
      req.headers?.[headerKey] || req.query?.[key] || req.body?.[key] || req.params?.[key];
    if (value !== undefined && value !== null && value !== '') {
      ids[key] = String(value);
    }
  }
  return ids;
}

/**
 * Build a deterministic idempotency key for admin threshold operations from
 * the governance identifiers. Returns null when no identifiers are present.
 */
function buildThresholdIdempotencyKey(req, governanceIds) {
  const parts = GOVERNANCE_ID_KEYS.map((k) => governanceIds[k]).filter(Boolean);
  if (parts.length === 0) return null;
  return `admin-threshold:${req.method}:${req.path}:${parts.join(':')}`;
}

const auditMiddleware = (req, res, next) => {
  const match = ROUTE_MAP.find((r) => r.method === req.method && r.pattern.test(req.path));

  if (!match) return next();

  const isAdminThreshold = ADMIN_THRESHOLD_PATTERN.test(req.path);
  const governanceIds = resolveGovernanceIds(req);

  // Admin threshold path: enforce authorization and idempotency.
  if (isAdminThreshold) {
    if (!req.headers['x-admin-api-key']) {
      return res.status(403).json({
        error: 'Forbidden',
        code: 'ADMIN_THRESHOLD_UNAUTHORIZED',
        message: 'Admin authorization is required for threshold operations.',
        governance: governanceIds,
      });
    }

    const idempotencyKey = buildThresholdIdempotencyKey(req, governanceIds);
    if (idempotencyKey) {
      const existing = checkIdempotency(idempotencyKey);
      if (existing) {
        // Replay the stored response without writing a duplicate audit record.
        return res.status(existing.statusCode || 200).json(existing.body);
      }
    }

    const originalJson = res.json.bind(res);
    res.json = (body) => {
      const statusCode = res.statusCode;

      try {
        auditService.log({
          category: match.category,
          action: match.action,
          actor: resolveActor(req),
          resourceId: resolveResourceId(req),
          metadata: {
            ...governanceIds,
            ...(statusCode >= 400 ? { error: body?.error } : {}),
          },
          statusCode,
          ipAddress: req.ip,
        });
      } catch (err) {
        // Dependency failure: surface a structured 503 rather than losing the event.
        return res.status(503).json({
          error: 'Service Unavailable',
          code: 'AUDIT_DEPENDENCY_FAILURE',
          message: 'Audit logging is unavailable; the operation was not recorded.',
          governance: governanceIds,
        });
      }

      if (idempotencyKey) {
        storeIdempotency(idempotencyKey, { statusCode, body });
      }

      originalJson(body);
      return res;
    };

    return next();
  }

  // Capture response status after it's sent
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    originalJson(body);

    auditService.log({
      category: match.category,
      action: match.action,
      actor: resolveActor(req),
      resourceId: resolveResourceId(req),
      metadata: res.statusCode >= 400 ? { error: body?.error } : undefined,
      statusCode: res.statusCode,
      ipAddress: req.ip,
    });

    return res;
  };

  next();
};

export default auditMiddleware;
