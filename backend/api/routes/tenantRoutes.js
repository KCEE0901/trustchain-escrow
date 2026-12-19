import express from 'express';
import tenantController from '../controllers/tenantController.js';

const router = express.Router();

router.get('/', tenantController.getCurrentTenant);
router.get('/metrics', tenantController.getTenantMetrics);

export default router;
