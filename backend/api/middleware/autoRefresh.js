/**
 * Auto-Refresh Middleware
 *
 * Automatically refreshes access tokens when they're close to expiring.
 * Provides seamless UX without requiring manual token refresh.
 */

import jwt from 'jsonwebtoken';
import refreshTokenService from '../../services/refreshTokenService.js';
import cookieUtils from '../../lib/cookieUtils.js';
import { withRetry } from '../../lib/retryUtils.js';
import { withTimeout } from '../../middleware/timeout.js';

const REFRESH_THRESHOLD_MS = 2 * 60 * 1000; // 2 minutes before expiry

// Explicit retry/timeout budget for the refresh dependency (dispute evidence path)
const REFRESH_RETRY_OPTIONS = {
  maxRetries: 2,
  baseDelayMs: 100,
  maxDelayMs: 1000,
  backoffFactor: 2,
};
const REFRESH_TIMEOUT_MS = 5000;

/**
 * Extract Trustchain governance identifiers from the request so they are
 * preserved across every retry attempt and into the refresh context.
 * @param {object} req - Express request
 * @returns {object} Governance context
 */
function extractGovernanceContext(req) {
  const header = (name) => req.get(name) || undefined;
  return {
    policyId: req.body?.policyId || header('X-Policy-Id'),
    approvalId: req.body?.approvalId || header('X-Approval-Id'),
    disputeId: req.body?.disputeId || header('X-Dispute-Id'),
    auditId: req.body?.auditId || header('X-Audit-Id'),
  };
}

/**
 * Determine whether a refresh failure is an authorization failure (403)
 * versus a dependency failure (503).
 * @param {Error} error
 * @returns {boolean}
 */
function isAuthorizationFailure(error) {
  const message = error?.message || '';
  return (
    error?.code === 'UNAUTHORIZED' ||
    error?.statusCode === 403 ||
    message.includes('blacklisted') ||
    message.includes('revoked') ||
    message.includes('Invalid') ||
    message.includes('expired')
  );
}

/**
 * Execute the refresh dependency with explicit retry, backoff, and timeout
 * budget while propagating governance identifiers on each attempt.
 * @param {string} refreshToken
 * @param {object} deviceInfo
 * @param {object} req
 * @param {object} governanceContext
 * @returns {Promise<object>} New tokens
 */
async function rotateWithGovernance(refreshToken, deviceInfo, req, governanceContext) {
  const attemptContext = {
    ...deviceInfo,
    governance: governanceContext,
  };

  return withRetry(
    () =>
      withTimeout(
        () =>
          refreshTokenService.rotateRefreshToken(
            refreshToken,
            attemptContext,
            req.ip,
            req.get('User-Agent'),
          ),
        REFRESH_TIMEOUT_MS,
        'refreshTokenService.rotateRefreshToken',
      ),
    REFRESH_RETRY_OPTIONS,
  );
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

    try {
      // Decode token without verification to check expiry
      const decoded = jwt.decode(token);

      if (!decoded || !decoded.exp) {
        return next();
      }

      const timeUntilExpiry = decoded.exp * 1000 - Date.now();

      // Only refresh if token is close to expiring
      if (timeUntilExpiry > refreshThreshold) {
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
        return next();
      }

      // Attempt to refresh the token
      const deviceInfo = {
        type: 'auto_refresh',
        originalUserAgent: req.get('User-Agent'),
      };
      const governanceContext = extractGovernanceContext(req);

      const newTokens = await rotateWithGovernance(
        refreshToken,
        deviceInfo,
        req,
        governanceContext,
      );

      // Set new access token in response header
      res.setHeader('X-New-Access-Token', newTokens.accessToken);

      // Optionally set new refresh token in cookie
      if (enableCookieRefresh) {
        cookieUtils.setRefreshTokenCookie(res, newTokens.refreshToken);
      }

      // Update the authorization header for downstream middleware
      req.headers.authorization = `Bearer ${newTokens.accessToken}`;

      console.log(`[AutoRefresh] Token refreshed for user ${decoded.userId}`);
    } catch (error) {
      const governanceContext = extractGovernanceContext(req);

      // Authorization failure: reject the refresh attempt explicitly (403)
      if (isAuthorizationFailure(error)) {
        console.warn('[AutoRefresh] Unauthorized refresh attempt:', {
          message: error.message,
          ...governanceContext,
        });
        return res.status(403).json({
          error: 'Refresh token rejected',
          code: 'REFRESH_UNAUTHORIZED',
          governance: governanceContext,
        });
      }

      // Dependency failure (timeout or exhausted retries): surface 503 with
      // structured error code rather than silently dropping governance context.
      console.warn('[AutoRefresh] Refresh dependency failed:', {
        message: error.message,
        ...governanceContext,
      });
      return res.status(503).json({
        error: 'Token refresh temporarily unavailable',
        code: 'REFRESH_DEPENDENCY_UNAVAILABLE',
        retryable: true,
        governance: governanceContext,
      });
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
      const governanceContext = extractGovernanceContext(req);

      const tokens = await rotateWithGovernance(
        refreshToken,
        deviceInfo,
        req,
        governanceContext,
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
      const governanceContext = extractGovernanceContext(req);
      console.error('[RefreshRoute] Error:', error.message, governanceContext);

      if (error.message.includes('blacklisted')) {
        return res.status(403).json({ error: 'Token has been revoked' });
      }
      if (error.message.includes('Invalid') || error.message.includes('expired')) {
        return res.status(403).json({ error: 'Invalid refresh token' });
      }

      // Dependency timeout or exhausted retries: explicit 503 with structured code
      if (error.code === 'TIMEOUT' || error.code === 'RETRY_EXHAUSTED' || error.retryable) {
        return res.status(503).json({
          error: 'Token refresh temporarily unavailable',
          code: 'REFRESH_DEPENDENCY_UNAVAILABLE',
          retryable: true,
          governance: governanceContext,
        });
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
  REFRESH_RETRY_OPTIONS,
  REFRESH_TIMEOUT_MS,
  extractGovernanceContext,
  isAuthorizationFailure,
  rotateWithGovernance,
};
