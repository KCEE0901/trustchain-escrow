import express from 'express';
import adminAuth from '../middleware/adminAuth.js';
import complianceController from '../controllers/complianceController.js';
import auditService, { AuditCategory } from '../../services/auditService.js';

const router = express.Router();

const REPORT_TYPE_RE = /^[a-z][a-z0-9_-]{0,63}$/i;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// Validate path params before reaching the controller (#904).
router.param('type', (req, res, next, type) => {
  if (!REPORT_TYPE_RE.test(type)) {
    return res.status(400).json({ error: 'Invalid report type.' });
  }
  next();
});
router.param('id', (req, res, next, id) => {
  if (!ID_RE.test(id)) {
    return res.status(400).json({ error: 'Invalid id.' });
  }
  next();
});

// Audit trail + failure telemetry for every compliance call (#904, #905).
// Runs before adminAuth so rejected authorization attempts are recorded too.
router.use((req, res, next) => {
  const startedAt = Date.now();
  res.on('finish', () => {
    const failed = res.statusCode >= 400;
    const context = {
      route: `compliance${req.route?.path ?? req.path}`,
      method: req.method,
      statusCode: res.statusCode,
      durationMs: Date.now() - startedAt,
      policyId: req.params?.type,
      resourceId: req.params?.id,
      requestId: req.headers['x-request-id'],
    };
    if (failed) console.warn(JSON.stringify({ event: 'compliance.request_failed', ...context }));
    Promise.resolve(
      auditService.log({
        category: AuditCategory.ADMIN,
        action: failed ? 'COMPLIANCE_REQUEST_REJECTED' : 'COMPLIANCE_REQUEST',
        actor: req.admin?.id ?? req.user?.id ?? 'anonymous',
        resourceId: req.params?.id ?? req.params?.type,
        metadata: context,
        statusCode: res.statusCode,
        ipAddress: req.ip,
      })
    ).catch((err) =>
      console.error(JSON.stringify({ event: 'compliance.audit_failed', error: err.message, ...context }))
    );
  });
  next();
});

router.use(adminAuth);

router.get('/reports/:type', complianceController.generateReport);
router.get('/reports/:type/export', complianceController.exportReport);
router.post('/reports/:type/export-jobs', complianceController.startExportJob);
router.get('/export-jobs/:id', complianceController.getExportJob);
router.get('/export-jobs/:id/download', complianceController.downloadExportJob);
router.get('/schedules', complianceController.listSchedules);
router.post('/schedules', complianceController.createSchedule);
router.post('/schedules/:id/run', complianceController.runSchedule);
router.patch('/schedules/:id/disable', complianceController.disableSchedule);

export default router;
