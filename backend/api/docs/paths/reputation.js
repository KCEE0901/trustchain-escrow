/**
 * @openapi
 * /api/reputation/leaderboard:
 *   get:
 *     tags: [Reputation]
 *     summary: Top users by reputation score (paginated)
 *     description: Returns the leaderboard of users ranked by their on-chain reputation score. This endpoint has a stricter rate limit of 30 requests per minute.
 *     x-governance:
 *       cacheInvalidation:
 *         triggers:
 *           - arbitration_decision
 *           - approval
 *           - policy_change
 *         rule: Cached reputation/arbitration data is invalidated on arbitration decision, approval, and policy change events.
 *       identifiers:
 *         - policyId
 *         - approvalId
 *         - disputeId
 *         - auditId
 *     parameters:
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Paginated leaderboard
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
 *                         $ref: '#/components/schemas/ReputationRecord'
 *             example:
 *               data:
 *                 - address: "GABC...XYZ"
 *                   totalScore: 98.2
 *                   completedEscrows: 25
 *                   disputedEscrows: 0
 *                   disputesWon: 0
 *               page: 1
 *               limit: 20
 *               total: 150
 *               totalPages: 8
 *               hasNextPage: true
 *               hasPreviousPage: false
 *       401:
 *         description: Authorization failure (missing or invalid credentials)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       403:
 *         description: Authorization failure (insufficient permissions)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Dependency failure (reputation or governance service unavailable)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *
 * /api/reputation/{address}:
 *   get:
 *     tags: [Reputation]
 *     summary: Get the full reputation record for a Stellar address
 *     x-governance:
 *       cacheInvalidation:
 *         triggers:
 *           - arbitration_decision
 *           - approval
 *           - policy_change
 *         rule: Cached reputation/arbitration data is invalidated on arbitration decision, approval, and policy change events.
 *       identifiers:
 *         - policyId
 *         - approvalId
 *         - disputeId
 *         - auditId
 *     parameters:
 *       - $ref: '#/components/parameters/StellarAddress'
 *     responses:
 *       200:
 *         description: Reputation record (returns default zeroed record if not found)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReputationRecord'
 *             example:
 *               address: "GABC...XYZ"
 *               totalScore: 95.5
 *               completedEscrows: 12
 *               disputedEscrows: 1
 *               disputesWon: 1
 *               updatedAt: "2025-03-01T00:00:00Z"
 *       400:
 *         description: Invalid Stellar address
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Authorization failure (missing or invalid credentials)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       403:
 *         description: Authorization failure (insufficient permissions)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Dependency failure (reputation or governance service unavailable)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
