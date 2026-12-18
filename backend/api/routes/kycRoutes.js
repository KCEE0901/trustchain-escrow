import express from 'express';
import adminAuth from '../middleware/adminAuth.js';
import authMiddleware from '../middleware/auth.js';
import { authorizeBodyAddress, authorizeParamAddress } from '../middleware/authorization.js';
import kycController from '../controllers/kycController.js';
import {
  stellarAddressParam,
  stellarAddressBody,
  handleValidationErrors,
} from '../../middleware/validation.js';

const router = express.Router();

const WEBHOOK_BODY_TIMEOUT_MS = parseInt(process.env.KYC_WEBHOOK_BODY_TIMEOUT_MS || '10000', 10);

/**
 * Reads the raw webhook body for signature verification.
 * Retry/timeout contract: a stalled body read fails with 408 and a read error
 * with 400; neither is acknowledged, so Sumsub retries delivery (no silent loss).
 */
const captureRawBody = (req, _res, next) => {
  let data = '';
  let settled = false;
  const finish = (err) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    next(err);
  };
  const timer = setTimeout(() => {
    const error = new Error(`KYC webhook body read timed out after ${WEBHOOK_BODY_TIMEOUT_MS}ms`);
    error.status = 408;
    finish(error);
  }, WEBHOOK_BODY_TIMEOUT_MS);
  req.on('data', (chunk) => (data += chunk));
  req.on('end', () => {
    req.rawBody = data;
    finish();
  });
  req.on('error', (err) => {
    const error = new Error(`Failed to read KYC webhook request body: ${err.message}`, {
      cause: err,
    });
    error.status = 400;
    finish(error);
  });
};

/**
 * @route  POST /api/kyc/token
 * @desc   Generate a Sumsub SDK access token for the frontend widget.
 * @body   { address: string }
 */
router.post(
  '/token',
  authMiddleware,
  stellarAddressBody('address'),
  handleValidationErrors,
  authorizeBodyAddress('address'),
  kycController.getToken,
);

/**
 * @route  GET /api/kyc/status/:address
 * @desc   Get KYC verification status for a Stellar address.
 */
router.get(
  '/status/:address',
  authMiddleware,
  stellarAddressParam('address'),
  handleValidationErrors,
  authorizeParamAddress('address'),
  kycController.getStatus,
);

/**
 * @route  POST /api/kyc/webhook
 * @desc   Sumsub webhook endpoint — updates verification status.
 */
router.post('/webhook', captureRawBody, express.json(), kycController.webhook);
router.get('/admin', adminAuth, kycController.adminList);
router.get('/admin/:address/history', adminAuth, kycController.adminHistory);
router.patch('/admin/:address/status', adminAuth, express.json(), kycController.adminOverride);

export default router;
