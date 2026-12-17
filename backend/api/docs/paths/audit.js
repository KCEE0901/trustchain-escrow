/**
 * @openapi
 * /api/audit:
 *   get:
 *     tags: [Audit]
 *     summary: Search audit logs (admin only)
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - name: category
 *         in: query
 *         description: Filter by audit category
 *         schema:
 *           type: string
 *           example: "escrow"
 *       - name: action
 *         in: query
 *         description: Filter by action name
 *         schema:
 *           type: string
 *           example: "create"
 *       - name: actor
 *         in: query
 *         description: Filter by actor (user address or system)
 *         schema:
 *           type: string
 *       - name: resourceId
 *         in: query
 *         description: Filter by resource ID
 *         schema:
 *           type: string
 *       - name: from
 *         in: query
 *         description: ISO datetime — filter entries from this time
 *         schema:
 *           type: string
 *           format: date-time
 *           example: "2025-01-01T00:00:00Z"
 *       - name: to
 *         in: query
 *         description: ISO datetime — filter entries up to this time
 *         schema:
 *           type: string
 *           format: date-time
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated audit log entries
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/PaginatedResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/AuditEntry'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/audit/export:
 *   get:
 *     tags: [Audit]
 *     summary: Export audit logs as CSV (admin only, max 10 000 rows)
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - name: category
 *         in: query
 *         schema:
 *           type: string
 *       - name: action
 *         in: query
 *         schema:
 *           type: string
 *       - name: actor
 *         in: query
 *         schema:
 *           type: string
 *       - name: resourceId
 *         in: query
 *         schema:
 *           type: string
 *       - name: from
 *         in: query
 *         schema:
 *           type: string
 *           format: date-time
 *       - name: to
 *         in: query
 *         schema:
 *           type: string
 *           format: date-time
 *     responses:
 *       200:
 *         description: CSV file download
 *         headers:
 *           Content-Disposition:
 *             schema:
 *               type: string
 *               example: 'attachment; filename="audit-export-1234567890.csv"'
 *         content:
 *           text/csv:
 *             schema:
 *               type: string
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * components:
 *   schemas:
 *     AuditEntry:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *         category:
 *           type: string
 *           example: "escrow"
 *         action:
 *           type: string
 *           example: "create"
 *         actor:
 *           type: string
 *           example: "GABC...XYZ"
 *         resourceId:
 *           type: string
 *           example: "42"
 *         metadata:
 *           type: object
 *           description: >
 *             Free-form audit metadata. Compliance audit entries include the
 *             Trustchain governance identifiers (policyId, approvalId,
 *             disputeId, auditId) when present at the boundary so the
 *             decision, rejection, and recovery trail can be correlated.
 *           properties:
 *             policyId:
 *               type: string
 *               description: Governance policy identifier in effect for the action
 *               example: "policy-escrow-001"
 *             approvalId:
 *               type: string
 *               description: Approval record identifier for the governed action
 *               example: "approval-1234"
 *             disputeId:
 *               type: string
 *               description: Dispute identifier associated with the action
 *               example: "dispute-42"
 *             auditId:
 *               type: string
 *               description: Audit trail identifier correlating related entries
 *               example: "audit-9f8e7d"
 *         createdAt:
 *           type: string
 *           format: date-time
 *     ErrorEnvelope:
 *       type: object
 *       description: >
 *         Standard error envelope returned on authorization or dependency
 *         failures. Governance identifiers (policyId, approvalId, disputeId,
 *         auditId) are echoed when available so operators can trace the
 *         rejection or recovery path.
 *       properties:
 *         error:
 *           type: object
 *           properties:
 *             code:
 *               type: string
 *               example: "AUTHORIZATION_FAILED"
 *             message:
 *               type: string
 *               example: "Admin authorization required for audit access"
 *             policyId:
 *               type: string
 *               nullable: true
 *             approvalId:
 *               type: string
 *               nullable: true
 *             disputeId:
 *               type: string
 *               nullable: true
 *             auditId:
 *               type: string
 *               nullable: true
 */
