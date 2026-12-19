/**
 * PDF Routes
 *
 * Mounted at /api/escrows (alongside existing escrow routes).
 *
 * POST /api/escrows/:id/generate-pdf  — generate & store contract PDF
 * POST /api/escrows/:id/sign-pdf      — record cryptographic wallet signature
 */

import express from 'express';
import { Counter, Histogram, register } from 'prom-client';
import authMiddleware from '../middleware/auth.js';
import {
  generatePdf,
  signPdfHandler,
  validateEscrowId,
  validateSignPdf,
} from '../controllers/pdfController.js';

const router = express.Router();
router.use(authMiddleware);

const pdfResults = register.getSingleMetric('trustchain_pdf_route_results_total') || new Counter({
  name: 'trustchain_pdf_route_results_total',
  help: 'PDF route requests by operation and bounded outcome',
  labelNames: ['operation', 'outcome', 'status'],
});
const pdfDuration = register.getSingleMetric('trustchain_pdf_route_duration_seconds') || new Histogram({
  name: 'trustchain_pdf_route_duration_seconds',
  help: 'PDF route request duration',
  labelNames: ['operation', 'outcome'],
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30],
});

function withPdfMetrics(operation, handler) {
  return async (req, res, next) => {
    const started = Date.now();
    try {
      await handler(req, res, next);
      const status = res.statusCode;
      const outcome = status < 400 ? 'success' : status < 500 ? 'rejected' : 'failure';
      pdfResults.labels(operation, outcome, String(status)).inc();
      pdfDuration.labels(operation, outcome).observe(Math.min(30, (Date.now() - started) / 1000));
    } catch (error) {
      pdfResults.labels(operation, 'failure', '500').inc();
      pdfDuration.labels(operation, 'failure').observe(Math.min(30, (Date.now() - started) / 1000));
      next(error);
    }
  };
}

router.post('/:id/generate-pdf', validateEscrowId, withPdfMetrics('generate', generatePdf));
router.post('/:id/sign-pdf', validateEscrowId, validateSignPdf, withPdfMetrics('sign', signPdfHandler));

export default router;
