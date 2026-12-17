/**
 * @openapi
 * /api/kyc/token:
 *   post:
 *     tags: [KYC]
 *     summary: Generate a Sumsub SDK access token for the frontend widget
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [address]
 *             properties:
 *               address:
 *                 type: string
 *                 description: Stellar public key of the user
 *                 example: "GABC...XYZ"
 *     responses:
 *       200:
 *         description: Sumsub SDK token
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 token:
 *                   type: string
 *                   description: Short-lived Sumsub access token for the frontend widget
 *                   example: "sbx:abc123..."
 *                 userId:
 *                   type: string
 *                   example: "GABC...XYZ"
 *       400:
 *         description: Missing address
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/kyc/status/{address}:
 *   get:
 *     tags: [KYC]
 *     summary: Get KYC verification status for a Stellar address
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     responses:
 *       200:
 *         description: KYC status record
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 address:
 *                   type: string
 *                   example: "GABC...XYZ"
 *                 status:
 *                   type: string
 *                   enum: [Pending, Init, Processing, Approved, Declined]
 *                   example: "Approved"
 *                 updatedAt:
 *                   type: string
 *                   format: date-time
 *       404:
 *         $ref: '#/components/responses/NotFound'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/kyc/webhook:
 *   post:
 *     tags: [KYC]
 *     summary: Sumsub webhook — updates KYC verification status
 *     description: Called by Sumsub when a verification review is completed. The raw body is used for HMAC signature verification. This endpoint is called by Sumsub, not by API consumers.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             description: Sumsub webhook event payload
 *     responses:
 *       200:
 *         description: Webhook processed
 *       400:
 *         description: Invalid signature
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/kyc/admin:
 *   get:
 *     tags: [KYC]
 *     summary: Admin — list all KYC records
 *     description: >
 *       Paginated listing of KYC records. Pagination input is validated against
 *       explicit upper bounds; invalid or out-of-range values are rejected with
 *       a 400 error envelope. Governance context identifiers (policyId,
 *       approvalId, disputeId, auditId) are echoed in response headers so each
 *       boundary preserves the Trustchain governance trail.
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - name: status
 *         in: query
 *         description: Filter by KYC status
 *         schema:
 *           type: string
 *           enum: [Pending, Init, Processing, Approved, Declined]
 *       - name: page
 *         in: query
 *         description: 1-based page number (default 1, minimum 1)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *       - name: limit
 *         in: query
 *         description: Page size (default 20, minimum 1, maximum 100)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 20
 *       - name: policyId
 *         in: query
 *         description: Governance policy identifier to scope the listing
 *         schema:
 *           type: string
 *       - name: approvalId
 *         in: query
 *         description: Governance approval identifier to scope the listing
 *         schema:
 *           type: string
 *       - name: disputeId
 *         in: query
 *         description: Governance dispute identifier to scope the listing
 *         schema:
 *           type: string
 *       - name: auditId
 *         in: query
 *         description: Governance audit identifier to scope the listing
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Paginated KYC records
 *         headers:
 *           X-Policy-Id:
 *             description: Governance policy identifier applied to this response
 *             schema:
 *               type: string
 *           X-Approval-Id:
 *             description: Governance approval identifier applied to this response
 *             schema:
 *               type: string
 *           X-Dispute-Id:
 *             description: Governance dispute identifier applied to this response
 *             schema:
 *               type: string
 *           X-Audit-Id:
 *             description: Governance audit identifier applied to this response
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/PaginatedResponse'
 *                 - type: object
 *                   properties:
 *                     policyId:
 *                       type: string
 *                       description: Governance policy identifier
 *                     approvalId:
 *                       type: string
 *                       description: Governance approval identifier
 *                     disputeId:
 *                       type: string
 *                       description: Governance dispute identifier
 *                     auditId:
 *                       type: string
 *                       description: Governance audit identifier
 *       400:
 *         description: Invalid or out-of-range pagination input (page < 1, limit < 1, limit > 100, or non-integer values)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Governance or KYC dependency unavailable; request rejected without data loss
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
