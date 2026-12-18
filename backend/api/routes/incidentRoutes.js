/**
 * Incident Routes — all protected by adminAuth
 */

import express from 'express';
import adminAuth from '../middleware/adminAuth.js';
import incidentController from '../controllers/incidentController.js';
import { logger } from '../../lib/logger.js';

const router = express.Router();
router.use(adminAuth);

/** Rejects malformed incident ids with 400 before reaching the controller. */
router.param('id', (req, res, next, id) => {
  if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) {
    logger.warn({ event: 'incident.validation_failed', incidentId: id, path: req.originalUrl });
    return res.status(400).json({ error: 'Invalid incident id' });
  }
  next();
});

/** Records failure telemetry for any non-2xx incident response. */
router.use((req, res, next) => {
  res.on('finish', () => {
    if (res.statusCode >= 400) {
      logger.warn({
        event: 'incident.request_failed',
        method: req.method,
        path: req.originalUrl,
        incidentId: req.params?.id,
        statusCode: res.statusCode,
      });
    }
  });
  next();
});

/** GET  /api/incidents           — list all incidents */
router.get('/', incidentController.listIncidents);

/** GET  /api/incidents/oncall    — current on-call engineer */
router.get('/oncall', incidentController.getOnCall);

/** POST /api/incidents           — create a new incident */
router.post('/', incidentController.createIncident);

/** GET  /api/incidents/:id       — get incident detail */
router.get('/:id', incidentController.getIncident);

/** PATCH /api/incidents/:id/status — transition status */
router.patch('/:id/status', incidentController.updateStatus);

/** POST /api/incidents/:id/post-mortem — attach post-mortem */
router.post('/:id/post-mortem', incidentController.attachPostMortem);

/** POST /api/incidents/:id/link-escrows — link affected escrows to incident */
router.post('/:id/link-escrows', incidentController.linkEscrows);
router.post('/:id/escrows', incidentController.linkEscrows);

export default router;
