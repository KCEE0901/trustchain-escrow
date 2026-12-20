/**
 * @openapi
 * /api/users/{address}:
 *   get:
 *     tags: [Users]
 *     summary: Get user profile (reputation + recent escrows)
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     responses:
 *       200:
 *         description: User profile
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 address:
 *                   type: string
 *                   example: "GABC...XYZ"
 *                 reputation:
 *                   $ref: '#/components/schemas/ReputationRecord'
 *                 recentEscrows:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Escrow'
 *             example:
 *               address: "GABC...XYZ"
 *               reputation:
 *                 totalScore: 95.5
 *                 completedEscrows: 12
 *                 disputedEscrows: 1
 *                 disputesWon: 1
 *               recentEscrows: []
 *       400:
 *         description: Invalid Stellar address
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: "Invalid Stellar address"
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/users/{address}/escrows:
 *   get:
 *     tags: [Users]
 *     summary: List escrows for a user (paginated)
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *       - name: role
 *         in: query
 *         description: Filter by user role in the escrow
 *         schema:
 *           type: string
 *           enum: [client, freelancer, all]
 *           default: all
 *       - name: status
 *         in: query
 *         description: Filter by escrow status
 *         schema:
 *           type: string
 *           enum: [Active, Completed, Disputed, Cancelled]
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated escrow list for the user
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PaginatedResponse'
 *       400:
 *         description: Invalid Stellar address
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/users/{address}/stats:
 *   get:
 *     tags: [Users]
 *     summary: Get aggregated stats for a user
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     responses:
 *       200:
 *         description: User statistics
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 total_volume:
 *                   type: string
 *                   description: Total escrow volume in stroops
 *                   example: "10000000000"
 *                 completion_rate:
 *                   type: number
 *                   format: float
 *                   description: Percentage of escrows completed (0–100)
 *                   example: 91.7
 *                 avg_milestone_approval_time_hours:
 *                   type: number
 *                   format: float
 *                   description: Average hours from milestone submission to approval
 *                   example: 24.5
 *       400:
 *         description: Invalid Stellar address
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/users/{address}/export:
 *   get:
 *     tags: [Users]
 *     summary: Export all user data as JSON
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     responses:
 *       200:
 *         description: Full user data export
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 version:
 *                   type: string
 *                   example: "1.0"
 *                 exportedAt:
 *                   type: string
 *                   format: date-time
 *                 userAddress:
 *                   type: string
 *                 data:
 *                   type: object
 *                   properties:
 *                     escrows:
 *                       type: array
 *                       items: {}
 *                     payments:
 *                       type: array
 *                       items: {}
 *                     kyc:
 *                       type: object
 *                     reputation:
 *                       $ref: '#/components/schemas/ReputationRecord'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/users/{address}/export/file:
 *   get:
 *     tags: [Users]
 *     summary: Download user data as a file
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     responses:
 *       200:
 *         description: JSON file download
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/users/{address}/import:
 *   post:
 *     tags: [Users]
 *     summary: Import user data from a previously exported JSON payload
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [data]
 *             properties:
 *               data:
 *                 type: object
 *                 description: Previously exported user data object
 *               mode:
 *                 type: string
 *                 enum: [merge, replace]
 *                 default: merge
 *     responses:
 *       200:
 *         description: Import results
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 results:
 *                   type: object
 *                 governance:
 *                   type: object
 *                   description: >-
 *                     Structured governance metrics for the rollback governance
 *                     path. Every metric is tied to the governance identifiers
 *                     (policyId, approvalId, disputeId, auditId) so decisions,
 *                     rejections, and recoveries remain auditable at each boundary.
 *                   properties:
 *                     policyId:
 *                       type: string
 *                       description: Identifier of the governance policy applied
 *                       example: "policy_01HZX"
 *                     approvalId:
 *                       type: string
 *                       description: Identifier of the approval record for this operation
 *                       example: "approval_01HZY"
 *                     disputeId:
 *                       type: string
 *                       nullable: true
 *                       description: Identifier of the related dispute, if any
 *                       example: "dispute_01HZZ"
 *                     auditId:
 *                       type: string
 *                       description: Identifier of the audit trail entry for this operation
 *                       example: "audit_01J00"
 *                     decisions:
 *                       type: object
 *                       description: Counts of governance decisions taken during the rollback path
 *                       properties:
 *                         approved:
 *                           type: integer
 *                           example: 1
 *                         rejected:
 *                           type: integer
 *                           example: 0
 *                         pending:
 *                           type: integer
 *                           example: 0
 *                     rejectionReasons:
 *                       type: array
 *                       description: Structured reasons for any governance rejection
 *                       items:
 *                         type: object
 *                         properties:
 *                           code:
 *                             type: string
 *                             example: "POLICY_VIOLATION"
 *                           message:
 *                             type: string
 *                             example: "Rollback rejected by governance policy"
 *                           policyId:
 *                             type: string
 *                             example: "policy_01HZX"
 *                           approvalId:
 *                             type: string
 *                             example: "approval_01HZY"
 *                           disputeId:
 *                             type: string
 *                             nullable: true
 *                             example: "dispute_01HZZ"
 *                           auditId:
 *                             type: string
 *                             example: "audit_01J00"
 *                     recoveryOutcomes:
 *                       type: array
 *                       description: Structured outcomes of governance recovery attempts
 *                       items:
 *                         type: object
 *                         properties:
 *                           status:
 *                             type: string
 *                             enum: [recovered, rolled_back, failed]
 *                             example: "recovered"
 *                           policyId:
 *                             type: string
 *                             example: "policy_01HZX"
 *                           approvalId:
 *                             type: string
 *                             example: "approval_01HZY"
 *                           disputeId:
 *                             type: string
 *                             nullable: true
 *                             example: "dispute_01HZZ"
 *                           auditId:
 *                             type: string
 *                             example: "audit_01J00"
 *             example:
 *               success: true
 *               results: {}
 *               governance:
 *                 policyId: "policy_01HZX"
 *                 approvalId: "approval_01HZY"
 *                 disputeId: "dispute_01HZZ"
 *                 auditId: "audit_01J00"
 *                 decisions:
 *                   approved: 1
 *                   rejected: 0
 *                   pending: 0
 *                 rejectionReasons: []
 *                 recoveryOutcomes:
 *                   - status: "recovered"
 *                     policyId: "policy_01HZX"
 *                     approvalId: "approval_01HZY"
 *                     disputeId: "dispute_01HZZ"
 *                     auditId: "audit_01J00"
 *       400:
 *         description: Invalid import payload
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         description: >-
 *           Authorization failure: the caller is not permitted to perform the
 *           rollback governance operation. The response carries the governance
 *           identifiers (policyId, approvalId, disputeId, auditId) for audit.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: "Forbidden: rollback governance authorization failed"
 *               policyId: "policy_01HZX"
 *               approvalId: "approval_01HZY"
 *               disputeId: "dispute_01HZZ"
 *               auditId: "audit_01J00"
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: >-
 *           Dependency failure: a required governance dependency (policy store,
 *           approval service, or audit log) is unavailable. No data is silently
 *           dropped; the operation can be retried with the same governance
 *           identifiers.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: "Governance dependency unavailable"
 *               policyId: "policy_01HZX"
 *               approvalId: "approval_01HZY"
 *               disputeId: "dispute_01HZZ"
 *               auditId: "audit_01J00"
 */
