/**
 * @openapi
 * /api/payments/checkout:
 *   post:
 *     tags: [Payments]
 *     summary: Create a Stripe Checkout session
 *     description: >
 *       Initiates a fiat on-ramp via Stripe. Requires the user to have an Approved KYC status.
 *       When the payment is associated with an escrow, the Trustchain governance policy approval
 *       boundary is enforced: the caller must present a valid bearer token and, for governed
 *       escrows, supply the policy/approval identifiers. The audit identifier supplied (or
 *       generated) at this boundary is propagated to downstream payment, dispute, and audit
 *       records and echoed back in error telemetry metadata.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - name: X-Audit-Id
 *         in: header
 *         required: false
 *         description: >
 *           Optional caller-supplied audit correlation identifier. When omitted, the server
 *           generates one and returns it in the `X-Audit-Id` response header and in error
 *           telemetry metadata.
 *         schema:
 *           type: string
 *           minLength: 8
 *           maxLength: 128
 *           pattern: '^[A-Za-z0-9._:-]+$'
 *           example: "audit-2024-0001"
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [address, amountUsd]
 *             properties:
 *               address:
 *                 type: string
 *                 description: Stellar public key of the payer
 *                 example: "GABC...XYZ"
 *               amountUsd:
 *                 type: number
 *                 description: Amount in USD
 *                 example: 100
 *               escrowId:
 *                 type: string
 *                 description: Optional escrow ID to associate the payment with
 *                 example: "42"
 *               policyId:
 *                 type: string
 *                 description: >
 *                   Trustchain governance policy identifier governing this payment. Required when
 *                   `escrowId` references a governed escrow; validated against the active policy
 *                   before the checkout session is created.
 *                 minLength: 1
 *                 maxLength: 128
 *                 pattern: '^[A-Za-z0-9._:-]+$'
 *                 example: "policy-escrow-v1"
 *               approvalId:
 *                 type: string
 *                 description: >
 *                   Governance approval identifier authorizing this payment under `policyId`.
 *                   Required when the policy requires explicit approval; rejected with 409 when the
 *                   approval is missing, expired, or already consumed.
 *                 minLength: 1
 *                 maxLength: 128
 *                 pattern: '^[A-Za-z0-9._:-]+$'
 *                 example: "approval-0001"
 *               disputeId:
 *                 type: string
 *                 description: >
 *                   Optional dispute identifier when the payment is raised in the context of an
 *                   existing dispute. Preserved on the payment record and audit trail.
 *                 minLength: 1
 *                 maxLength: 128
 *                 pattern: '^[A-Za-z0-9._:-]+$'
 *                 example: "dispute-0001"
 *               auditId:
 *                 type: string
 *                 description: >
 *                   Optional audit identifier for the governance decision. If omitted, the server
 *                   generates one; the resolved value is propagated to the payment record and
 *                   returned in the `X-Audit-Id` response header.
 *                 minLength: 8
 *                 maxLength: 128
 *                 pattern: '^[A-Za-z0-9._:-]+$'
 *                 example: "audit-2024-0001"
 *           examples:
 *             basic:
 *               summary: Fund an escrow
 *               value:
 *                 address: "GABC...XYZ"
 *                 amountUsd: 100
 *                 escrowId: "42"
 *             governed:
 *               summary: Fund a governed escrow with policy approval
 *               value:
 *                 address: "GABC...XYZ"
 *                 amountUsd: 100
 *                 escrowId: "42"
 *                 policyId: "policy-escrow-v1"
 *                 approvalId: "approval-0001"
 *                 auditId: "audit-2024-0001"
 *     responses:
 *       200:
 *         description: Stripe Checkout session created
 *         headers:
 *           X-Audit-Id:
 *             description: Resolved governance audit identifier for this request
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 sessionId:
 *                   type: string
 *                   example: "cs_test_abc123..."
 *                 url:
 *                   type: string
 *                   format: uri
 *                   example: "https://checkout.stripe.com/pay/cs_test_abc123..."
 *       400:
 *         description: Missing fields or KYC not approved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             examples:
 *               kycRequired:
 *                 value: { error: "KYC verification required before making payments" }
 *       401:
 *         description: >
 *           Missing or invalid bearer token at the governance approval boundary. The response
 *           includes audit/telemetry metadata identifying the rejected request.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GovernanceError'
 *             examples:
 *               unauthorized:
 *                 value:
 *                   error: "Authentication required for governed payment"
 *                   code: "GOVERNANCE_UNAUTHORIZED"
 *                   policyId: "policy-escrow-v1"
 *                   auditId: "audit-2024-0001"
 *                   telemetry:
 *                     event: "governance.payment.checkout.rejected"
 *                     reason: "missing_or_invalid_token"
 *       403:
 *         description: >
 *           Authenticated caller is not authorized to act under the referenced policy or approval
 *           (e.g. operator lacks the governance role, or approval belongs to another party).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GovernanceError'
 *             examples:
 *               forbidden:
 *                 value:
 *                   error: "Caller is not authorized under the referenced governance policy"
 *                   code: "GOVERNANCE_FORBIDDEN"
 *                   policyId: "policy-escrow-v1"
 *                   approvalId: "approval-0001"
 *                   auditId: "audit-2024-0001"
 *                   telemetry:
 *                     event: "governance.payment.checkout.rejected"
 *                     reason: "policy_role_denied"
 *       409:
 *         description: >
 *           Governance state conflict: the approval is missing, expired, already consumed, or the
 *           escrow is under an open dispute that blocks new payments.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GovernanceError'
 *             examples:
 *               approvalConflict:
 *                 value:
 *                   error: "Approval is not valid for this policy"
 *                   code: "GOVERNANCE_APPROVAL_CONFLICT"
 *                   policyId: "policy-escrow-v1"
 *                   approvalId: "approval-0001"
 *                   disputeId: "dispute-0001"
 *                   auditId: "audit-2024-0001"
 *                   telemetry:
 *                     event: "governance.payment.checkout.rejected"
 *                     reason: "approval_expired_or_consumed"
 *       422:
 *         description: >
 *           Governance identifiers failed validation (malformed `policyId`, `approvalId`,
 *           `disputeId`, or `auditId`). No payment record is created and no data is silently
 *           dropped; the rejected payload identifiers are echoed in telemetry metadata.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GovernanceError'
 *             examples:
 *               invalidGovernanceId:
 *                 value:
 *                   error: "Invalid governance identifier"
 *                   code: "GOVERNANCE_VALIDATION_FAILED"
 *                   policyId: "policy escrow v1!"
 *                   auditId: "audit-2024-0001"
 *                   telemetry:
 *                     event: "governance.payment.checkout.rejected"
 *                     reason: "invalid_identifier_format"
 *                     field: "policyId"
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: >
 *           Governance dependency unavailable (policy store, approval service, or audit sink).
 *           The request is rejected without creating a payment; operators should retry after the
 *           dependency recovers. Telemetry metadata records the failing dependency.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GovernanceError'
 *             examples:
 *               dependencyUnavailable:
 *                 value:
 *                   error: "Governance dependency unavailable"
 *                   code: "GOVERNANCE_DEPENDENCY_UNAVAILABLE"
 *                   policyId: "policy-escrow-v1"
 *                   auditId: "audit-2024-0001"
 *                   telemetry:
 *                     event: "governance.payment.checkout.failed"
 *                     reason: "policy_store_unavailable"
 *                     retryable: true
 *
 * /api/payments/status/{sessionId}:
 *   get:
 *     tags: [Payments]
 *     summary: Get payment record by Stripe session ID
 *     parameters:
 *       - name: sessionId
 *         in: path
 *         required: true
 *         description: Stripe Checkout session ID
 *         schema:
 *           type: string
 *           example: "cs_test_abc123..."
 *     responses:
 *       200:
 *         description: Payment record
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id:
 *                   type: string
 *                 sessionId:
 *                   type: string
 *                 address:
 *                   type: string
 *                 amountUsd:
 *                   type: number
 *                 status:
 *                   type: string
 *                   enum: [pending, completed, failed, refunded]
 *                 createdAt:
 *                   type: string
 *                   format: date-time
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/payments/{address}:
 *   get:
 *     tags: [Payments]
 *     summary: List all payments for a Stellar address
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     responses:
 *       200:
 *         description: List of payments
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   id:
 *                     type: string
 *                   amountUsd:
 *                     type: number
 *                   status:
 *                     type: string
 *                   createdAt:
 *                     type: string
 *                     format: date-time
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/payments/{paymentId}/refund:
 *   post:
 *     tags: [Payments]
 *     summary: Issue a full refund for a completed payment
 *     description: >
 *       Issues a full refund for a completed payment. Refunds on governed payments cross the
 *       Trustchain policy approval boundary: the caller must present a valid bearer token and
 *       supply the policy/approval identifiers when the payment was created under a governance
 *       policy. The audit identifier is propagated to the refund record and audit trail.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - name: paymentId
 *         in: path
 *         required: true
 *         description: Internal payment record ID
 *         schema:
 *           type: string
 *       - name: X-Audit-Id
 *         in: header
 *         required: false
 *         description: >
 *           Optional caller-supplied audit correlation identifier. When omitted, the server
 *           generates one and returns it in the `X-Audit-Id` response header and in error
 *           telemetry metadata.
 *         schema:
 *           type: string
 *           minLength: 8
 *           maxLength: 128
 *           pattern: '^[A-Za-z0-9._:-]+$'
 *           example: "audit-2024-0002"
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               policyId:
 *                 type: string
 *                 description: >
 *                   Trustchain governance policy identifier governing this refund. Required when
 *                   the payment was created under a governance policy.
 *                 minLength: 1
 *                 maxLength: 128
 *                 pattern: '^[A-Za-z0-9._:-]+$'
 *                 example: "policy-escrow-v1"
 *               approvalId:
 *                 type: string
 *                 description: >
 *                   Governance approval identifier authorizing this refund under `policyId`.
 *                   Required when the policy requires explicit approval; rejected with 409 when the
 *                   approval is missing, expired, or already consumed.
 *                 minLength: 1
 *                 maxLength: 128
 *                 pattern: '^[A-Za-z0-9._:-]+$'
 *                 example: "approval-0002"
 *               disputeId:
 *                 type: string
 *                 description: >
 *                   Optional dispute identifier when the refund is issued in the context of an
 *                   existing dispute. Preserved on the refund record and audit trail.
 *                 minLength: 1
 *                 maxLength: 128
 *                 pattern: '^[A-Za-z0-9._:-]+$'
 *                 example: "dispute-0001"
 *               auditId:
 *                 type: string
 *                 description: >
 *                   Optional audit identifier for the governance decision. If omitted, the server
 *                   generates one; the resolved value is propagated to the refund record and
 *                   returned in the `X-Audit-Id` response header.
 *                 minLength: 8
 *                 maxLength: 128
 *                 pattern: '^[A-Za-z0-9._:-]+$'
 *                 example: "audit-2024-0002"
 *           examples:
 *             governedRefund:
 *               summary: Refund a governed payment
 *               value:
 *                 policyId: "policy-escrow-v1"
 *                 approvalId: "approval-0002"
 *                 auditId: "audit-2024-0002"
 *     responses:
 *       200:
 *         description: Refund issued
 *         headers:
 *           X-Audit-Id:
 *             description: Resolved governance audit identifier for this request
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 refundId:
 *                   type: string
 *       400:
 *         description: Payment not eligible for refund
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: >
 *           Missing or invalid bearer token at the governance approval boundary. The response
 *           includes audit/telemetry metadata identifying the rejected request.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GovernanceError'
 *             examples:
 *               unauthorized:
 *                 value:
 *                   error: "Authentication required for governed refund"
 *                   code: "GOVERNANCE_UNAUTHORIZED"
 *                   policyId: "policy-escrow-v1"
 *                   auditId: "audit-2024-0002"
 *                   telemetry:
 *                     event: "governance.payment.refund.rejected"
 *                     reason: "missing_or_invalid_token"
 *       403:
 *         description: >
 *           Authenticated caller is not authorized to issue this refund under the referenced
 *           policy or approval.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GovernanceError'
 *             examples:
 *               forbidden:
 *                 value:
 *                   error: "Caller is not authorized to refund under the referenced governance policy"
 *                   code: "GOVERNANCE_FORBIDDEN"
 *                   policyId: "policy-escrow-v1"
 *                   approvalId: "approval-0002"
 *                   auditId: "audit-2024-0002"
 *                   telemetry:
 *                     event: "governance.payment.refund.rejected"
 *                     reason: "policy_role_denied"
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       409:
 *         description: >
 *           Governance state conflict: the approval is missing, expired, already consumed, or the
 *           payment is under an open dispute that blocks refunds.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GovernanceError'
 *             examples:
 *               approvalConflict:
 *                 value:
 *                   error: "Approval is not valid for this policy"
 *                   code: "GOVERNANCE_APPROVAL_CONFLICT"
 *                   policyId: "policy-escrow-v1"
 *                   approvalId: "approval-0002"
 *                   disputeId: "dispute-0001"
 *                   auditId: "audit-2024-0002"
 *                   telemetry:
 *                     event: "governance.payment.refund.rejected"
 *                     reason: "approval_expired_or_consumed"
 *       422:
 *         description: >
 *           Governance identifiers failed validation (malformed `policyId`, `approvalId`,
 *           `disputeId`, or `auditId`). No refund is issued and no data is silently dropped; the
 *           rejected payload identifiers are echoed in telemetry metadata.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GovernanceError'
 *             examples:
 *               invalidGovernanceId:
 *                 value:
 *                   error: "Invalid governance identifier"
 *                   code: "GOVERNANCE_VALIDATION_FAILED"
 *                   policyId: "policy escrow v1!"
 *                   auditId: "audit-2024-0002"
 *                   telemetry:
 *                     event: "governance.payment.refund.rejected"
 *                     reason: "invalid_identifier_format"
 *                     field: "policyId"
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: >
 *           Governance dependency unavailable (policy store, approval service, or audit sink).
 *           The refund is not issued; operators should retry after the dependency recovers.
 *           Telemetry metadata records the failing dependency.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/GovernanceError'
 *             examples:
 *               dependencyUnavailable:
 *                 value:
 *                   error: "Governance dependency unavailable"
 *                   code: "GOVERNANCE_DEPENDENCY_UNAVAILABLE"
 *                   policyId: "policy-escrow-v1"
 *                   auditId: "audit-2024-0002"
 *                   telemetry:
 *                     event: "governance.payment.refund.failed"
 *                     reason: "approval_service_unavailable"
 *                     retryable: true
 *
 * /api/payments/webhook:
 *   post:
 *     tags: [Payments]
 *     summary: Stripe webhook receiver
 *     description: Receives Stripe webhook events to update payment status. The request body must be the raw payload for signature verification. This endpoint is called by Stripe, not by API consumers.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             description: Stripe event object
 *     responses:
 *       200:
 *         description: Webhook processed
 *       400:
 *         description: Invalid signature or payload
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 */

/**
 * Governance contract regression check for the payments path documentation.
 *
 * Asserts that the policy approval boundary on `/api/payments/checkout` and
 * `/api/payments/{paymentId}/refund` documents the governance identifiers
 * (policyId, approvalId, disputeId, auditId), bearer auth, and the governance
 * failure responses (401, 403, 409, 422, 503) with audit/telemetry metadata.
 * Runs at module load in test environments so drift is caught immediately.
 */
const GOVERNANCE_ID_FIELDS = ['policyId', 'approvalId', 'disputeId', 'auditId'];
const GOVERNANCE_FAILURE_RESPONSES = ['401', '403', '409', '422', '503'];

const assertGovernanceContract = () => {
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, 'payments.js'), 'utf8');

  const operations = [
    { name: '/api/payments/checkout', start: '/api/payments/checkout:', end: '/api/payments/status/{sessionId}:' },
    { name: '/api/payments/{paymentId}/refund', start: '/api/payments/{paymentId}/refund:', end: '/api/payments/webhook:' },
  ];

  const failures = [];

  for (const op of operations) {
    const startIdx = source.indexOf(op.start);
    const endIdx = source.indexOf(op.end, startIdx + op.start.length);
    if (startIdx === -1 || endIdx === -1) {
      failures.push(`${op.name}: operation block not found`);
      continue;
    }
    const block = source.slice(startIdx, endIdx);

    if (!/security:\s*\n\s*-\s*bearerAuth:\s*\[\]/.test(block)) {
      failures.push(`${op.name}: missing bearerAuth security requirement`);
    }

    for (const field of GOVERNANCE_ID_FIELDS) {
      if (!new RegExp(`\\b${field}:\\s*\\n\\s*type:\\s*string`).test(block)) {
        failures.push(`${op.name}: missing governance identifier field "${field}"`);
      }
    }

    if (!/pattern:\s*'\^\[A-Za-z0-9\._:\-\]\+\$'/.test(block)) {
      failures.push(`${op.name}: missing identifier pattern validation`);
    }

    for (const status of GOVERNANCE_FAILURE_RESPONSES) {
      if (!new RegExp(`\\n\\s{7}${status}:\\s*\\n`).test(block)) {
        failures.push(`${op.name}: missing governance failure response ${status}`);
      }
    }

    if (!/telemetry:/.test(block)) {
      failures.push(`${op.name}: missing failure telemetry metadata`);
    }

    if (!/auditId:/.test(block)) {
      failures.push(`${op.name}: missing audit identifier propagation`);
    }
  }

  if (failures.length > 0) {
    throw new Error(`Payments governance contract regression:\n- ${failures.join('\n- ')}`);
  }
};

if (process.env.NODE_ENV === 'test') {
  assertGovernanceContract();
}

module.exports = { assertGovernanceContract, GOVERNANCE_ID_FIELDS, GOVERNANCE_FAILURE_RESPONSES };