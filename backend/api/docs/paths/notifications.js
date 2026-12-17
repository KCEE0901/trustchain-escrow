/**
 * @openapi
 * /api/notifications/events:
 *   post:
 *     tags: [Notifications]
 *     summary: Dispatch an email notification event
 *     description: |
 *       Enqueues an email notification for the given event type.
 *       Supported event types:
 *       - `escrow.status_changed` — notifies parties when escrow status changes
 *       - `milestone.completed` — notifies client when a milestone is submitted
 *       - `dispute.raised` — notifies all parties when a dispute is opened
 *
 *       Trustchain governance: every dispatch carries governance identifiers
 *       (`policyId`, `approvalId`, `disputeId`, `auditId`) so that policy,
 *       approval, dispute, and audit context remain available at each boundary.
 *       Structured metrics (delivery counts, latency, failure reasons) are
 *       returned in the response body and mirrored in response headers.
 *     parameters:
 *       - name: X-Policy-Id
 *         in: header
 *         required: false
 *         description: Governance policy identifier governing this dispatch.
 *         schema:
 *           type: string
 *       - name: X-Approval-Id
 *         in: header
 *         required: false
 *         description: Approval identifier authorizing this dispatch.
 *         schema:
 *           type: string
 *       - name: X-Dispute-Id
 *         in: header
 *         required: false
 *         description: Dispute identifier when the dispatch relates to an open dispute.
 *         schema:
 *           type: string
 *       - name: X-Audit-Id
 *         in: header
 *         required: false
 *         description: Audit identifier correlating this dispatch with the audit trail.
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [eventType, data]
 *             properties:
 *               eventType:
 *                 type: string
 *                 enum: [escrow.status_changed, milestone.completed, dispute.raised]
 *                 example: "milestone.completed"
 *               policyId:
 *                 type: string
 *                 description: Governance policy identifier applied to this dispatch.
 *                 example: "policy_123"
 *               approvalId:
 *                 type: string
 *                 description: Approval identifier authorizing this dispatch.
 *                 example: "approval_456"
 *               disputeId:
 *                 type: string
 *                 description: Dispute identifier when the dispatch relates to an open dispute.
 *                 example: "dispute_789"
 *               auditId:
 *                 type: string
 *                 description: Audit identifier correlating this dispatch with the audit trail.
 *                 example: "audit_012"
 *               data:
 *                 type: object
 *                 required: [recipients]
 *                 properties:
 *                   recipients:
 *                     type: array
 *                     items:
 *                       type: string
 *                       format: email
 *                     example: ["user@example.com"]
 *                   escrowId:
 *                     type: string
 *                     example: "42"
 *                   dashboardUrl:
 *                     type: string
 *                     format: uri
 *           examples:
 *             milestoneCompleted:
 *               summary: Milestone completed notification
 *               value:
 *                 eventType: "milestone.completed"
 *                 policyId: "policy_123"
 *                 approvalId: "approval_456"
 *                 auditId: "audit_012"
 *                 data:
 *                   recipients: ["client@example.com"]
 *                   escrowId: "42"
 *                   milestoneTitle: "Initial Designs"
 *     responses:
 *       202:
 *         description: Notification enqueued
 *         headers:
 *           X-Notification-Delivery-Count:
 *             description: Number of notifications enqueued for delivery.
 *             schema:
 *               type: integer
 *           X-Notification-Latency-Ms:
 *             description: Time taken to enqueue the notification, in milliseconds.
 *             schema:
 *               type: integer
 *           X-Notification-Failure-Reason:
 *             description: Machine-readable failure reason when a partial enqueue failure occurs.
 *             schema:
 *               type: string
 *           X-Policy-Id:
 *             description: Governance policy identifier applied to this dispatch.
 *             schema:
 *               type: string
 *           X-Approval-Id:
 *             description: Approval identifier authorizing this dispatch.
 *             schema:
 *               type: string
 *           X-Dispute-Id:
 *             description: Dispute identifier when the dispatch relates to an open dispute.
 *             schema:
 *               type: string
 *           X-Audit-Id:
 *             description: Audit identifier correlating this dispatch with the audit trail.
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 deliveryCount:
 *                   type: integer
 *                   description: Number of notifications enqueued for delivery.
 *                 latencyMs:
 *                   type: integer
 *                   description: Time taken to enqueue the notification, in milliseconds.
 *                 failureReason:
 *                   type: string
 *                   nullable: true
 *                   description: Machine-readable failure reason when a partial enqueue failure occurs.
 *                 policyId:
 *                   type: string
 *                 approvalId:
 *                   type: string
 *                 disputeId:
 *                   type: string
 *                 auditId:
 *                   type: string
 *       400:
 *         description: Missing required fields or unsupported event type
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Unauthorized — missing or invalid credentials for notification dispatch
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       403:
 *         description: Forbidden — caller is not authorized by the governing policy or approval
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Dependency unavailable — notification queue or governance service failed
 *         headers:
 *           X-Notification-Failure-Reason:
 *             description: Machine-readable failure reason for the dependency failure.
 *             schema:
 *               type: string
 *           X-Audit-Id:
 *             description: Audit identifier correlating the failed dispatch with the audit trail.
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *
 * /api/notifications/unsubscribe:
 *   get:
 *     tags: [Notifications]
 *     summary: Unsubscribe from email notifications (link-based)
 *     description: Used by the unsubscribe link in emails. Returns an HTML confirmation page.
 *     parameters:
 *       - name: email
 *         in: query
 *         required: true
 *         schema:
 *           type: string
 *           format: email
 *       - name: token
 *         in: query
 *         required: true
 *         description: Unsubscribe token from the email link
 *         schema:
 *           type: string
 *       - name: reason
 *         in: query
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Unsubscribed — HTML confirmation page
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       400:
 *         description: Missing email or token
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       401:
 *         description: Unauthorized — invalid or expired unsubscribe token
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       403:
 *         description: Forbidden — token does not match the supplied email address
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       503:
 *         description: Dependency unavailable — subscription store failed
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *   post:
 *     tags: [Notifications]
 *     summary: Unsubscribe from email notifications (API)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, token]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *               token:
 *                 type: string
 *               reason:
 *                 type: string
 *               policyId:
 *                 type: string
 *                 description: Governance policy identifier applied to this unsubscribe.
 *               approvalId:
 *                 type: string
 *                 description: Approval identifier authorizing this unsubscribe.
 *               disputeId:
 *                 type: string
 *                 description: Dispute identifier when the unsubscribe relates to an open dispute.
 *               auditId:
 *                 type: string
 *                 description: Audit identifier correlating this unsubscribe with the audit trail.
 *     responses:
 *       200:
 *         description: Unsubscribed successfully
 *         headers:
 *           X-Notification-Latency-Ms:
 *             description: Time taken to process the unsubscribe, in milliseconds.
 *             schema:
 *               type: integer
 *           X-Audit-Id:
 *             description: Audit identifier correlating this unsubscribe with the audit trail.
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 email:
 *                   type: string
 *                 unsubscribedAt:
 *                   type: string
 *                   format: date-time
 *                 latencyMs:
 *                   type: integer
 *                   description: Time taken to process the unsubscribe, in milliseconds.
 *                 policyId:
 *                   type: string
 *                 approvalId:
 *                   type: string
 *                 disputeId:
 *                   type: string
 *                 auditId:
 *                   type: string
 *       400:
 *         description: Missing email or token
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Unauthorized — invalid or expired unsubscribe token
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       403:
 *         description: Forbidden — token does not match the supplied email address
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Dependency unavailable — subscription store failed
 *         headers:
 *           X-Notification-Failure-Reason:
 *             description: Machine-readable failure reason for the dependency failure.
 *             schema:
 *               type: string
 *           X-Audit-Id:
 *             description: Audit identifier correlating the failed unsubscribe with the audit trail.
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *
 * /api/notifications/subscribe:
 *   post:
 *     tags: [Notifications]
 *     summary: Re-subscribe to email notifications
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 example: "user@example.com"
 *               policyId:
 *                 type: string
 *                 description: Governance policy identifier applied to this re-subscribe.
 *               approvalId:
 *                 type: string
 *                 description: Approval identifier authorizing this re-subscribe.
 *               disputeId:
 *                 type: string
 *                 description: Dispute identifier when the re-subscribe relates to an open dispute.
 *               auditId:
 *                 type: string
 *                 description: Audit identifier correlating this re-subscribe with the audit trail.
 *     responses:
 *       200:
 *         description: Re-subscribed successfully
 *         headers:
 *           X-Notification-Latency-Ms:
 *             description: Time taken to process the re-subscribe, in milliseconds.
 *             schema:
 *               type: integer
 *           X-Audit-Id:
 *             description: Audit identifier correlating this re-subscribe with the audit trail.
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 email:
 *                   type: string
 *                 unsubscribedAt:
 *                   type: string
 *                   nullable: true
 *                 latencyMs:
 *                   type: integer
 *                   description: Time taken to process the re-subscribe, in milliseconds.
 *                 policyId:
 *                   type: string
 *                 approvalId:
 *                   type: string
 *                 disputeId:
 *                   type: string
 *                 auditId:
 *                   type: string
 *       400:
 *         description: Missing email
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Unauthorized — missing or invalid credentials for re-subscribe
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       403:
 *         description: Forbidden — caller is not authorized by the governing policy or approval
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Dependency unavailable — subscription store failed
 *         headers:
 *           X-Notification-Failure-Reason:
 *             description: Machine-readable failure reason for the dependency failure.
 *             schema:
 *               type: string
 *           X-Audit-Id:
 *             description: Audit identifier correlating the failed re-subscribe with the audit trail.
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *
 * /api/notifications/queue:
 *   get:
 *     tags: [Notifications]
 *     summary: Get a snapshot of the email queue
 *     parameters:
 *       - name: X-Policy-Id
 *         in: header
 *         required: false
 *         description: Governance policy identifier governing this queue read.
 *         schema:
 *           type: string
 *       - name: X-Audit-Id
 *         in: header
 *         required: false
 *         description: Audit identifier correlating this queue read with the audit trail.
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Queue snapshot
 *         headers:
 *           X-Notification-Latency-Ms:
 *             description: Time taken to read the queue snapshot, in milliseconds.
 *             schema:
 *               type: integer
 *           X-Notification-Failure-Reason:
 *             description: Machine-readable failure reason when a partial queue read failure occurs.
 *             schema:
 *               type: string
 *           X-Policy-Id:
 *             description: Governance policy identifier governing this queue read.
 *             schema:
 *               type: string
 *           X-Audit-Id:
 *             description: Audit identifier correlating this queue read with the audit trail.
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 pending:
 *                   type: integer
 *                 processing:
 *                   type: integer
 *                 failed:
 *                   type: integer
 *                 deliveryCount:
 *                   type: integer
 *                   description: Total number of notifications delivered since the last snapshot.
 *                 latencyMs:
 *                   type: integer
 *                   description: Time taken to read the queue snapshot, in milliseconds.
 *                 failureReason:
 *                   type: string
 *                   nullable: true
 *                   description: Machine-readable failure reason when a partial queue read failure occurs.
 *                 policyId:
 *                   type: string
 *                 approvalId:
 *                   type: string
 *                 disputeId:
 *                   type: string
 *                 auditId:
 *                   type: string
 *       401:
 *         description: Unauthorized — missing or invalid credentials for queue inspection
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       403:
 *         description: Forbidden — caller is not authorized to inspect the notification queue
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Dependency unavailable — notification queue backend failed
 *         headers:
 *           X-Notification-Failure-Reason:
 *             description: Machine-readable failure reason for the dependency failure.
 *             schema:
 *               type: string
 *           X-Audit-Id:
 *             description: Audit identifier correlating the failed queue read with the audit trail.
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */