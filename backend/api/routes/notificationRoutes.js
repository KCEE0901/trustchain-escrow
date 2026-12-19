import express from 'express';
import emailService from '../../services/emailService.js';
import adminAuth from '../middleware/adminAuth.js';

const router = express.Router();

const errorResponse = (res, status, code, message) =>
  res.status(status).json({ error: { code, message } });

function getBaseUrl() {
  return process.env.EMAIL_BASE_URL || 'http://localhost:4000';
}

function getDashboardUrl(eventType, data) {
  if (data.dashboardUrl) return data.dashboardUrl;
  if (eventType === 'dispute.raised') {
    return `${getBaseUrl()}/disputes/${data.escrowId}`;
  }
  return `${getBaseUrl()}/escrows/${data.escrowId}`;
}

async function enqueueNotification(eventType, data) {
  const payload = {
    ...data,
    dashboardUrl: getDashboardUrl(eventType, data),
  };

  switch (eventType) {
    case 'escrow.status_changed':
      return emailService.notifyEscrowStatusChange(payload);
    case 'milestone.completed':
      return emailService.notifyMilestoneCompleted(payload);
    case 'dispute.raised':
      return emailService.notifyDisputeRaised(payload);
    default:
      throw new Error('Unsupported notification event type');
  }
}

router.post('/events', adminAuth, async (req, res) => {
  try {
    const { eventType, data } = req.body || {};
    if (!eventType || !data || !Array.isArray(data.recipients) || data.recipients.length === 0) {
      return errorResponse(res, 400, 'INVALID_NOTIFICATION_EVENT', 'eventType and data.recipients are required');
    }

    const result = await enqueueNotification(eventType, data);
    return res.status(202).json(result);
  } catch (error) {
    return errorResponse(res, 400, 'NOTIFICATION_ENQUEUE_FAILED', error.message);
  }
});

router.get('/unsubscribe', async (req, res) => {
  try {
    const { email, token, reason } = req.query;
    if (!email || !token) {
      return errorResponse(res, 400, 'MISSING_UNSUBSCRIBE_FIELDS', 'email and token are required');
    }

    await emailService.unsubscribe(email, token, reason);
    return res
      .status(200)
      .send('<h1>You have been unsubscribed from escrow notification emails.</h1>');
  } catch (error) {
    return errorResponse(res, 400, 'UNSUBSCRIBE_FAILED', error.message);
  }
});

router.post('/unsubscribe', async (req, res) => {
  try {
    const { email, token, reason } = req.body || {};
    if (!email || !token) {
      return errorResponse(res, 400, 'MISSING_UNSUBSCRIBE_FIELDS', 'email and token are required');
    }

    const preference = await emailService.unsubscribe(email, token, reason);
    return res.json({ email: preference.email, unsubscribedAt: preference.unsubscribedAt });
  } catch (error) {
    return errorResponse(res, 400, 'UNSUBSCRIBE_FAILED', error.message);
  }
});

router.post('/subscribe', async (req, res) => {
  try {
    const { email, token } = req.body || {};
    if (!email || !token) {
      return errorResponse(res, 400, 'MISSING_SUBSCRIBE_FIELDS', 'email and token are required');
    }

    const existingPreference = await emailService.getPreference(email);
    if (existingPreference.unsubscribeToken !== token) {
      return errorResponse(res, 403, 'INVALID_RESUBSCRIBE_TOKEN', 'Invalid resubscribe token');
    }

    const updatedPreference = await emailService.resubscribe(email);
    return res.json({
      email: updatedPreference.email,
      unsubscribedAt: updatedPreference.unsubscribedAt,
    });
  } catch (error) {
    return errorResponse(res, 400, 'RESUBSCRIBE_FAILED', error.message);
  }
});

router.get('/queue', adminAuth, async (_req, res) => {
  const snapshot = await emailService.getQueueSnapshot();
  res.json(snapshot);
});

export default router;
