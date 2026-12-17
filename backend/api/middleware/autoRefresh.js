/**
 * Auto-Refresh Middleware
 *
 * Automatically refreshes access tokens when they're close to expiring.
 * Provides seamless UX without requiring manual token refresh.
 */

import jwt from 'jsonwebtoken';
import refreshTokenService from '../../services/refreshTokenService.js';
import cookieUtils from '../../lib/cookieUtils.js';

const REFRESH_THRESHOLD_MS = 2 * 60 * 1000; // 2 minutes before expiry

/**
 * Extract Trustchain governance identifiers from the request without
 * mutating it. Identifiers may arrive via headers, req.user, req.governance,
 * or req.body so they remain available at every boundary.
 * @param {object} req - Express request
 * @returns {object} governance identifiers (undefined when absent)
 */
function extractGovernanceContext(req) {
  const headers = (req && req.headers) || {};
  const user = (req && req.user) || {};
  const governance = (req && req.governance) || {};
  const body = (req && req.body) || {};

  const pick = (...values) => values.find((v) => v !== undefined && v !== null && v !== '');

  return {
    policyId: pick(
      headers['x-policy-id'],
      governance.policyId,
      user.policyId,
      body.policyId,
    ),
    approvalId: pick(
      headers['x-approval-id'],
      governance.approvalId,
      user.approvalId,
      body.approvalId,
    ),
    disputeId: pick(
      headers['x-dispute-id'],
      governance.disputeId,
      user.disputeId,
      body.disputeId,
    ),
    auditId: pick(
      headers['x-audit-id'],
      governance.auditId,
      user.auditId,
      body.auditId,
    ),
  };
}

/**
 * Emit a structured governance metric for the auto-refresh flow.
 * Records decision, rejection, and recovery outcomes together with any
 * available governance identifiers. Never throws and never alters
 * request/response behavior.
 * @param {string} event - Metric event name
 * @param {object} context - Structured metric context
 */
function emitGovernanceMetric(event, context = {}) {
  try {
    const record = {
      component: 'autoRefresh',
      event,
      timestamp: new Date().toISOString(),
      ...context,
    };
    console.log('[AutoRefresh][GovernanceMetric]', JSON.stringify(record));
  } catch {
    // Metrics must never break the request pipeline.
  }
}

/**
 * Middleware to auto-refresh access tokens
 * @param {object} options - Configuration options
 * @returns {function} Express middleware function
 */
function autoRefreshMiddleware(options = {}) {
  const {
    enableCookieRefresh = true,
    enableHeaderRefresh = true,
    refreshThreshold = REFRESH_THRESHOLD_MS,
  } = options;

  return async (req, res, next) => {
    const authHeader = req.header('Authorization');

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next();
    }

    const token = authHeader.split(' ')[1];
    const governanceContext = extractGovernanceContext(req);

    try {
      // Decode token without verification to check expiry
      const decoded = jwt.decode(token);

      if (!decoded || !decoded.exp) {
        emitGovernanceMetric('decision', {
          outcome: 'skipped',
          reason: 'undecodable_token',
          ...governanceContext,
        });
        return next();
      }

      const timeUntilExpiry = decoded.exp * 1000 - Date.now();

      // Only refresh if token is close to expiring
      if (timeUntilExpiry > refreshThreshold) {
        emitGovernanceMetric('decision', {
          outcome: 'skipped',
          reason: 'threshold_not_reached',
          userId: decoded.userId,
          ...governanceContext,
        });
        return next();
      }

      // Try to get refresh token from cookie or body
      let refreshToken = null;

      if (enableCookieRefresh) {
        refreshToken = cookieUtils.getRefreshTokenFromCookie(req);
      }

      if (!refreshToken && enableHeaderRefresh && req.body.refreshToken) {
        refreshToken = req.body.refreshToken;
      }

      if (!refreshToken) {
        emitGovernanceMetric('decision', {
          outcome: 'skipped',
          reason: 'missing_refresh_token',
          userId: decoded.userId,
          ...governanceContext,
        });
        return next();
      }

      // Attempt to refresh the token
      const deviceInfo = {
        type: 'auto_refresh',
        originalUserAgent: req.get('User-Agent'),
      };

      const newTokens = await refreshTokenService.rotateRefreshToken(
        refreshToken,
        deviceInfo,
        req.ip,
        req.get('User-Agent'),
      );

      // Set new access token in response header
      res.setHeader('X-New-Access-Token', newTokens.accessToken);

      // Optionally set new refresh token in cookie
      if (enableCookieRefresh) {
        cookieUtils.setRefreshTokenCookie(res, newTokens.refreshToken);
      }

      // Update the authorization header for downstream middleware
      req.headers.authorization = `Bearer ${newTokens.accessToken}`;

      emitGovernanceMetric('decision', {
        outcome: 'refreshed',
        userId: decoded.userId,
        ...governanceContext,
      });

      console.log(`[AutoRefresh] Token refreshed for user ${decoded.userId}`);
    } catch (error) {
      const errorMessage = (error && error.message) || '';
      const errorClass = (error && error.name) || 'Error';
      const isRejection =
        errorMessage.includes('blacklisted') ||
        errorMessage.includes('revoked') ||
        errorMessage.includes('Invalid') ||
        errorMessage.includes('expired');

      if (isRejection) {
        emitGovernanceMetric('rejection', {
          outcome: 'rejected',
          reason: errorMessage.includes('blacklisted') || errorMessage.includes('revoked')
            ? 'refresh_token_revoked'
            : 'refresh_token_invalid',
          errorClass,
          ...governanceContext,
        });
      }

      // Recovery: auto-refresh failed, but continue with original token.
      // Operator/governance response: log structured context and never
      // silently drop the failure.
      emitGovernanceMetric('recovery', {
        outcome: 'continue_with_original_token',
        reason: isRejection ? 'refresh_rejected' : 'refresh_dependency_failure',
        errorClass,
        errorMessage,
        ...governanceContext,
      });

      console.warn('[AutoRefresh] Failed to refresh token:', errorMessage);
    }

    next();
  };
}

/**
 * Middleware to handle token refresh errors gracefully
 */
function refreshErrorHandler() {
  return (err, req, res, next) => {
    if (err.name === 'TokenExpiredError') {
      // Check if we have a refresh token available
      const refreshToken = cookieUtils.getRefreshTokenFromCookie(req) || req.body.refreshToken;

      if (refreshToken) {
        return res.status(401).json({
          error: 'Access token expired',
          requiresRefresh: true,
          message: 'Please refresh your token',
        });
      }
    }

    next(err);
  };
}

/**
 * Helper function to check if token refresh is needed
 * @param {string} token - JWT token
 * @param {number} threshold - Time threshold in milliseconds
 * @returns {boolean} Whether refresh is needed
 */
function needsRefresh(token, threshold = REFRESH_THRESHOLD_MS) {
  try {
    const decoded = jwt.decode(token);
    if (!decoded || !decoded.exp) {
      return false;
    }

    const timeUntilExpiry = decoded.exp * 1000 - Date.now();
    return timeUntilExpiry <= threshold;
  } catch {
    return false;
  }
}

/**
 * Express route to handle explicit token refresh requests
 */
function createRefreshRoute() {
  return async (req, res) => {
    try {
      const { refreshToken } = req.body;

      if (!refreshToken) {
        return res.status(400).json({ error: 'Refresh token is required' });
      }

      const deviceInfo = {
        type: 'explicit_refresh',
        userAgent: req.get('User-Agent'),
      };

      const tokens = await refreshTokenService.rotateRefreshToken(
        refreshToken,
        deviceInfo,
        req.ip,
        req.get('User-Agent'),
      );

      // Set new refresh token in cookie if requested
      if (req.body.useCookie) {
        cookieUtils.setRefreshTokenCookie(res, tokens.refreshToken);
      }

      res.json({
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt,
      });
    } catch (error) {
      console.error('[RefreshRoute] Error:', error.message);

      if (error.message.includes('blacklisted')) {
        return res.status(403).json({ error: 'Token has been revoked' });
      }
      if (error.message.includes('Invalid') || error.message.includes('expired')) {
        return res.status(403).json({ error: 'Invalid refresh token' });
      }

      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

export default {
  autoRefreshMiddleware,
  refreshErrorHandler,
  needsRefresh,
  createRefreshRoute,
  REFRESH_THRESHOLD_MS,
  extractGovernanceContext,
  emitGovernanceMetric,
};
