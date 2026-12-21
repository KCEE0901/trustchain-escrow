/**
 * MFA Authentication Middleware
 *
 * Enforces multi-factor authentication for sensitive operations.
 * Validates that users have completed MFA verification before accessing
 * protected routes like admin panels and high-value operations.
 *
 * @module middleware/mfaAuth
 */

import jwt from 'jsonwebtoken';
import mfaService from '../../services/mfaService.js';
import cache from '../../lib/cache.js';
import { MFA_JWT_SECRET, JWT_ALGORITHM } from '../../config/secrets.js';

const MFA_SESSION_DURATION = 30 * 60 * 1000; // 30 minutes

const GOVERNANCE_METRIC_NAME = 'mfa_governance_decisions_total';

/**
 * Normalize a governance identifier value into a safe metric label.
 * Missing/empty identifiers are reported as 'none' so labels stay bounded.
 */
function normalizeGovernanceId(value) {
  if (value === undefined || value === null) return 'none';
  const str = String(value).trim();
  if (!str) return 'none';
  return str.slice(0, 128);
}

/**
 * Extract policy, approval, dispute, and audit identifiers from the request
 * (headers, body, params) into a normalized governance context object.
 */
export function extractGovernanceContext(req) {
  const headers = req?.headers || {};
  const body = req?.body || {};
  const params = req?.params || {};

  const pick = (...candidates) => {
    for (const candidate of candidates) {
      if (candidate !== undefined && candidate !== null && String(candidate).trim() !== '') {
        return normalizeGovernanceId(candidate);
      }
    }
    return 'none';
  };

  return {
    policyId: pick(
      headers['x-governance-policy-id'],
      headers['x-policy-id'],
      body.policyId,
      params.policyId,
    ),
    approvalId: pick(
      headers['x-governance-approval-id'],
      headers['x-approval-id'],
      body.approvalId,
      params.approvalId,
    ),
    disputeId: pick(
      headers['x-governance-dispute-id'],
      headers['x-dispute-id'],
      body.disputeId,
      params.disputeId,
    ),
    auditId: pick(
      headers['x-governance-audit-id'],
      headers['x-audit-id'],
      body.auditId,
      params.auditId,
    ),
  };
}

/**
 * Emit a structured governance metrics counter for the MFA governance path.
 * Labels: outcome (decision|rejection|recovery), reason, method.
 */
function emitGovernanceMetric({ outcome, reason, method, governanceContext }) {
  const labels = {
    outcome,
    reason,
    method: method || 'none',
    policy_id: governanceContext?.policyId || 'none',
    approval_id: governanceContext?.approvalId || 'none',
    dispute_id: governanceContext?.disputeId || 'none',
    audit_id: governanceContext?.auditId || 'none',
  };

  try {
    if (typeof cache?.incrementMetric === 'function') {
      cache.incrementMetric(GOVERNANCE_METRIC_NAME, labels);
    } else if (typeof cache?.recordMetric === 'function') {
      cache.recordMetric(GOVERNANCE_METRIC_NAME, labels);
    }
  } catch (metricError) {
    // Metrics must never break the governance path.
    console.error('[MFA Middleware] Failed to emit governance metric:', metricError);
  }

  console.info('[MFA Governance]', JSON.stringify({ metric: GOVERNANCE_METRIC_NAME, ...labels }));
}
=======

/**
 * Middleware to require MFA verification for sensitive operations
 *
 * Usage:
 *   router.post('/admin/users/:id/ban', authMiddleware, requireMfa, adminController.banUser)
 *   router.patch('/admin/settings', authMiddleware, requireMfa, adminController.updateSettings)
 */
export async function requireMfa(req, res, next) {
  const governanceContext = extractGovernanceContext(req);
  req.governanceContext = governanceContext;

  try {
    // User must be authenticated first
    if (!req.user || !req.user.address) {
      emitGovernanceMetric({
        outcome: 'rejection',
        reason: 'missing_authentication',
        method: 'none',
        governanceContext,
      });
      return res.status(401).json({
        error: 'Authentication required',
        mfaRequired: false,
      });
    }

    // Get user from database to check MFA status
    const userId = req.user.userId || req.user.id;
    const tenantId = req.tenant?.id || req.user.tenantId;

    if (!userId) {
      emitGovernanceMetric({
        outcome: 'rejection',
        reason: 'missing_user_id',
        method: 'none',
        governanceContext,
      });
      return res.status(401).json({
        error: 'User ID not found in token',
        mfaRequired: false,
      });
    }

    // Check if user requires MFA
    let mfaRequired;
    try {
      mfaRequired = await mfaService.requiresMfa(userId, tenantId);
    } catch (dependencyError) {
      emitGovernanceMetric({
        outcome: 'recovery',
        reason: 'mfa_service_failure',
        method: 'none',
        governanceContext,
      });
      console.error('[MFA Middleware] Dependency failure (mfaService.requiresMfa):', {
        error: dependencyError,
        governanceContext,
      });
      return res.status(500).json({ error: 'Internal server error during MFA verification' });
    }

    if (!mfaRequired) {
      // MFA not required for this user, proceed
      emitGovernanceMetric({
        outcome: 'decision',
        reason: 'mfa_not_required',
        method: 'none',
        governanceContext,
      });
      return next();
    }

    // Check if user has completed MFA in this session
    const mfaSessionKey = `mfa:session:${userId}`;
    let mfaSession;
    try {
      mfaSession = await cache.get(mfaSessionKey);
    } catch (dependencyError) {
      emitGovernanceMetric({
        outcome: 'recovery',
        reason: 'cache_get_failure',
        method: 'none',
        governanceContext,
      });
      console.error('[MFA Middleware] Dependency failure (cache.get):', {
        error: dependencyError,
        governanceContext,
      });
      return res.status(500).json({ error: 'Internal server error during MFA verification' });
    }

    if (mfaSession && mfaSession.verified) {
      // Valid MFA session exists, extend it
      try {
        await cache.set(mfaSessionKey, mfaSession, MFA_SESSION_DURATION / 1000);
      } catch (dependencyError) {
        emitGovernanceMetric({
          outcome: 'recovery',
          reason: 'cache_set_failure',
          method: mfaSession.method || 'none',
          governanceContext,
        });
        console.error('[MFA Middleware] Dependency failure (cache.set):', {
          error: dependencyError,
          governanceContext,
        });
        return res.status(500).json({ error: 'Internal server error during MFA verification' });
      }
      emitGovernanceMetric({
        outcome: 'decision',
        reason: 'cached_session_valid',
        method: mfaSession.method || 'none',
        governanceContext,
      });
      return next();
    }

    // Check for MFA token in header
    const mfaToken = req.headers['x-mfa-token'];

    if (!mfaToken) {
      emitGovernanceMetric({
        outcome: 'rejection',
        reason: 'missing_mfa_token',
        method: 'none',
        governanceContext,
      });
      return res.status(403).json({
        error: 'MFA verification required',
        mfaRequired: true,
        message:
          'This operation requires multi-factor authentication. Please complete MFA verification.',
      });
    }

    // Verify MFA token
    let mfaPayload;
    try {
      mfaPayload = jwt.verify(mfaToken, MFA_JWT_SECRET, { algorithms: [JWT_ALGORITHM] });
    } catch (err) {
      const reason = err?.name === 'TokenExpiredError' ? 'expired_mfa_token' : 'invalid_mfa_token';
      emitGovernanceMetric({
        outcome: 'rejection',
        reason,
        method: 'none',
        governanceContext,
      });
      return res.status(403).json({
        error: 'Invalid or expired MFA token',
        mfaRequired: true,
        message: 'Your MFA session has expired. Please verify again.',
      });
    }

    // Validate MFA token matches user
    if (mfaPayload.userId !== userId || mfaPayload.type !== 'mfa') {
      emitGovernanceMetric({
        outcome: 'rejection',
        reason: 'mismatched_mfa_token',
        method: mfaPayload.method || 'none',
        governanceContext,
      });
      return res.status(403).json({
        error: 'Invalid MFA token',
        mfaRequired: true,
      });
    }

    // Create MFA session
    try {
      await cache.set(
        mfaSessionKey,
        {
          verified: true,
          userId,
          tenantId,
          method: mfaPayload.method,
          verifiedAt: new Date().toISOString(),
        },
        MFA_SESSION_DURATION / 1000,
      );
    } catch (dependencyError) {
      emitGovernanceMetric({
        outcome: 'recovery',
        reason: 'cache_set_failure',
        method: mfaPayload.method || 'none',
        governanceContext,
      });
      console.error('[MFA Middleware] Dependency failure (cache.set):', {
        error: dependencyError,
        governanceContext,
      });
      return res.status(500).json({ error: 'Internal server error during MFA verification' });
    }

    // Attach MFA info to request
    req.mfaVerified = true;
    req.mfaMethod = mfaPayload.method;

    emitGovernanceMetric({
      outcome: 'decision',
      reason: 'mfa_verified',
      method: mfaPayload.method || 'none',
      governanceContext,
    });

    next();
  } catch (error) {
    emitGovernanceMetric({
      outcome: 'recovery',
      reason: 'unexpected_error',
      method: 'none',
      governanceContext,
    });
    console.error('[MFA Middleware] Error:', { error, governanceContext });
    return res.status(500).json({ error: 'Internal server error during MFA verification' });
  }
}

/**
 * Middleware to require MFA for high-value wallet operations
 *
 * Usage:
 *   router.post('/escrow/:id/release', authMiddleware, requireMfaForHighValue, escrowController.release)
 */
export async function requireMfaForHighValue(req, res, next) {
  try {
    const amount = req.body?.amount || req.params?.amount || 0;
    const threshold = parseFloat(process.env.MFA_HIGH_VALUE_THRESHOLD || '10000');

    // If amount is below threshold, skip MFA
    if (parseFloat(amount) < threshold) {
      return next();
    }

    // Otherwise, require MFA
    return requireMfa(req, res, next);
  } catch (error) {
    console.error('[MFA High Value Middleware] Error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Middleware to check if user has MFA enabled (informational only)
 * Adds req.mfaEnabled flag but doesn't block access
 */
export async function checkMfaStatus(req, res, next) {
  try {
    if (!req.user || !req.user.userId) {
      req.mfaEnabled = false;
      return next();
    }

    const userId = req.user.userId || req.user.id;
    const tenantId = req.tenant?.id || req.user.tenantId;

    const mfaRequired = await mfaService.requiresMfa(userId, tenantId);
    req.mfaEnabled = mfaRequired;

    next();
  } catch (error) {
    console.error('[MFA Status Check] Error:', error);
    req.mfaEnabled = false;
    next();
  }
}

/**
 * Generate MFA token after successful verification
 * This token is used in the x-mfa-token header for subsequent requests
 */
export function generateMfaToken(userId, tenantId, method) {
  return jwt.sign(
    {
      userId,
      tenantId,
      method,
      type: 'mfa',
      iat: Math.floor(Date.now() / 1000),
    },
    MFA_JWT_SECRET,
    { algorithm: JWT_ALGORITHM, expiresIn: '30m' }, // MFA token valid for 30 minutes
  );
}

export default {
  requireMfa,
  requireMfaForHighValue,
  checkMfaStatus,
  generateMfaToken,
  extractGovernanceContext,
};
