import express from 'express';
import { versioning } from '../middleware/version.js';
import { responseEnvelope } from '../middleware/responseEnvelope.js';

import disputeRoutes from '../routes/disputeRoutes.js';
import escrowRoutes from '../routes/escrowRoutes.js';
import eventRoutes from '../routes/eventRoutes.js';
import kycRoutes from '../routes/kycRoutes.js';
import notificationRoutes from '../routes/notificationRoutes.js';
import paymentRoutes from '../routes/paymentRoutes.js';
import reputationRoutes from '../routes/reputationRoutes.js';
import userRoutes from '../routes/userRoutes.js';
import auditRoutes from '../routes/auditRoutes.js';
import complianceRoutes from '../routes/complianceRoutes.js';
import expiryRoutes from '../routes/expiryRoutes.js';
import batchRoutes from '../routes/batchRoutes.js';
import { errorEnvelope } from '../middleware/audit.js';
import { createModuleLogger } from '../../config/logger.js';

const log = createModuleLogger('apiV1');
const router = express.Router();

const requestIdOf = (req) => req.requestId ?? req.correlationId ?? req.id ?? null;

const ACCEPTED_BODY_TYPES = ['application/json', 'multipart/form-data', 'application/x-www-form-urlencoded'];

/**
 * Request validation: a request that carries a body must declare a supported content
 * type. Anything else is rejected with 415 and the standard error envelope.
 */
function validateRequestBody(req, res, next) {
  const hasBody = Number(req.headers['content-length'] ?? 0) > 0 || 'transfer-encoding' in req.headers;
  if (!hasBody || req.is(ACCEPTED_BODY_TYPES)) return next();

  log.warn({
    message: 'api_v1_request_rejected',
    reason: 'unsupported_content_type',
    method: req.method,
    path: `${req.baseUrl}${req.path}`,
    contentType: req.headers['content-type'] ?? null,
    requestId: requestIdOf(req),
  });
  return res
    .status(415)
    .json(
      errorEnvelope(
        'UNSUPPORTED_MEDIA_TYPE',
        `Content-Type must be one of: ${ACCEPTED_BODY_TYPES.join(', ')}`,
        requestIdOf(req),
      ),
    );
}

/**
 * Failure telemetry: every 5xx response, and every connection closed before a response
 * was sent, is logged with the matched route pattern (not the raw URL) and request id.
 */
function failureTelemetry(req, res, next) {
  const context = () => ({
    method: req.method,
    route: `${req.baseUrl}${req.route?.path ?? '(unmatched)'}`,
    requestId: requestIdOf(req),
  });
  res.on('finish', () => {
    if (res.statusCode >= 500) {
      log.error({ message: 'api_v1_failure', statusCode: res.statusCode, ...context() });
    }
  });
  res.on('close', () => {
    if (!res.writableFinished) log.warn({ message: 'api_v1_aborted', ...context() });
  });
  next();
}

// Apply v1 versioning to all routes in this router
router.use(versioning('v1'));
router.use(failureTelemetry);
router.use(validateRequestBody);

// Standardise every JSON response from /api/v1/* into the consistent envelope:
//   success → { data, meta: { requestId, timestamp, version } }
//   error   → { error: { code, message } }
router.use(responseEnvelope);

router.use('/escrows', escrowRoutes);
router.use('/users', userRoutes);
router.use('/reputation', reputationRoutes);
router.use('/disputes', disputeRoutes);
router.use('/notifications', notificationRoutes);
router.use('/events', eventRoutes);
router.use('/kyc', kycRoutes);
router.use('/payments', paymentRoutes);
router.use('/audit', auditRoutes);
router.use('/compliance', complianceRoutes);
router.use('/expiry', expiryRoutes);

// Batch operations — execute multiple /api/v1/* requests in a single call.
// Auth is inherited from the parent request and propagated to each sub-request.
router.use('/batch', batchRoutes);

// Telemetry only: log unhandled errors from /api/v1/* and pass them on unchanged so the
// application's error handler still produces the response.
// eslint-disable-next-line no-unused-vars
router.use((err, req, _res, next) => {
  log.error({
    message: 'api_v1_unhandled_error',
    error: err?.message,
    method: req.method,
    path: `${req.baseUrl}${req.path}`,
    requestId: requestIdOf(req),
  });
  next(err);
});

export default router;
