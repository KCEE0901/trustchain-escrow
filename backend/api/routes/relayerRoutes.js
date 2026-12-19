/**
 * Relayer Routes
 *
 * API endpoints for meta-transaction relaying.
 */

import express from 'express';
import authMiddleware from '../middleware/auth.js';
import { createRelayer } from '../../services/relayerService.js';
import { errorsTotal } from '../../lib/metrics.js';
import { createModuleLogger } from '../../config/logger.js';

const router = express.Router();
const log = createModuleLogger('relayerRoutes');

function auditRelayerEvent(req, event, metadata = {}) {
  log.info(
    {
      event: `relayer.${event}`,
      actor: req.user?.address ?? req.adminId ?? 'unknown',
      requestId: req.id || req.headers['x-request-id'] || null,
      tenantId: req.tenant?.id ?? null,
      ...metadata,
    },
    'Relayer authorization audit event',
  );
}

function getRelayer() {
  if (!process.env.RELAYER_SECRET_KEY) return null;
  return createRelayer({
    network:
      process.env.STELLAR_NETWORK === 'mainnet'
        ? 'Public Global Stellar Network ; September 2015'
        : 'Test SDF Network ; September 2015',
    contractId: process.env.ESCROW_CONTRACT_ID,
    relayerSecret: process.env.RELAYER_SECRET_KEY,
  });
}

/**
 * POST /api/relayer/execute
 * Execute a meta-transaction
 */
router.post('/execute', authMiddleware, async (req, res) => {
  try {
    const relayer = getRelayer();
    if (!relayer) {
      auditRelayerEvent(req, 'unavailable');
      return res.status(503).json({ error: 'Relayer is not configured' });
    }

    const { metaTx, feeDelegation } = req.body;

    if (!metaTx) {
      return res.status(400).json({
        error: 'Meta-transaction data is required',
      });
    }

    // A bearer token authorizes only its own signed meta-transaction. Admins
    // may operate the relayer for recovery and governance workflows.
    if (!req.isAdmin && metaTx.signer && metaTx.signer !== req.user?.address) {
      auditRelayerEvent(req, 'authorization_denied', { signer: metaTx.signer });
      return res.status(403).json({ error: 'Meta-transaction signer does not match authenticated user' });
    }

    const result = await relayer.executeMetaTransaction(metaTx, feeDelegation);

    if (result.success) {
      auditRelayerEvent(req, 'executed', { signer: metaTx.signer, nonce: result.metaTxNonce });
      res.json({
        success: true,
        transactionHash: result.transactionHash,
        ledger: result.ledger,
        nonce: result.metaTxNonce,
      });
    } else {
      auditRelayerEvent(req, 'rejected', { signer: metaTx.signer, nonce: result.metaTxNonce });
      res.status(400).json({
        success: false,
        error: result.error,
        nonce: result.metaTxNonce,
      });
    }
  } catch (error) {
    console.error('Relayer execution error:', error);
    auditRelayerEvent(req, 'error', { error: error.message });
    errorsTotal.inc({ type: 'relayer_error', route: '/api/relayer/execute' });

    res.status(500).json({
      error: 'Failed to execute meta-transaction',
      details: error.message,
    });
  }
});

/**
 * GET /api/relayer/fee-estimate
 * Estimate fee for a meta-transaction
 */
router.post('/fee-estimate', authMiddleware, async (req, res) => {
  try {
    const relayer = getRelayer();
    if (!relayer) {
      auditRelayerEvent(req, 'unavailable');
      return res.status(503).json({ error: 'Relayer is not configured' });
    }

    const { metaTx } = req.body;

    if (!metaTx) {
      return res.status(400).json({
        error: 'Meta-transaction data is required',
      });
    }

    const estimatedFee = await relayer.estimateFee(metaTx);

    res.json({
      estimatedFee,
      feeToken: 'XLM',
      unit: 'stroops',
    });
  } catch (error) {
    console.error('Fee estimation error:', error);
    auditRelayerEvent(req, 'fee_estimation_error', { error: error.message });
    errorsTotal.inc({ type: 'fee_estimation_error', route: '/api/relayer/fee-estimate' });

    res.status(500).json({
      error: 'Failed to estimate fee',
      details: error.message,
    });
  }
});

/**
 * GET /api/relayer/status
 * Get relayer service status
 */
router.get('/status', (req, res) => {
  const relayer = getRelayer();
  res.json({
    status: relayer ? 'active' : 'unconfigured',
    network: process.env.STELLAR_NETWORK,
    contractId: process.env.ESCROW_CONTRACT_ID,
    relayerAddress: relayer ? relayer.relayerKeypair.publicKey() : null,
  });
});

export default router;
