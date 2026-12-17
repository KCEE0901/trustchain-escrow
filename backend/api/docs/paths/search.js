/**
 * @openapi
 * /api/search:
 *   get:
 *     tags: [Search]
 *     summary: Full-text search over escrows with fuzzy matching, filters, and facets
 *     parameters:
 *       - name: q
 *         in: query
 *         description: Free-text search term
 *         schema:
 *           type: string
 *           example: "design"
 *       - name: status
 *         in: query
 *         description: "Single or comma-separated statuses: Active,Completed,Disputed,Cancelled"
 *         schema:
 *           type: string
 *           example: "Active"
 *       - name: client
 *         in: query
 *         description: Exact client Stellar address
 *         schema:
 *           type: string
 *       - name: freelancer
 *         in: query
 *         description: Exact freelancer Stellar address
 *         schema:
 *           type: string
 *       - name: minAmount
 *         in: query
 *         schema:
 *           type: number
 *           example: 1000000000
 *       - name: maxAmount
 *         in: query
 *         schema:
 *           type: number
 *       - name: dateFrom
 *         in: query
 *         schema:
 *           type: string
 *           format: date
 *       - name: dateTo
 *         in: query
 *         schema:
 *           type: string
 *           format: date
 *       - name: sortBy
 *         in: query
 *         schema:
 *           type: string
 *           enum: [createdAt, totalAmount, status]
 *           default: createdAt
 *       - name: sortOrder
 *         in: query
 *         schema:
 *           type: string
 *           enum: [asc, desc]
 *           default: desc
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/Limit'
 *     responses:
 *       200:
 *         description: Search results with facets
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/PaginatedResponse'
 *                 - type: object
 *                   properties:
 *                     facets:
 *                       type: object
 *                       description: Aggregated facet counts for filtering UI
 *                       properties:
 *                         status:
 *                           type: object
 *                           additionalProperties:
 *                             type: integer
 *             example:
 *               data: []
 *               page: 1
 *               limit: 20
 *               total: 0
 *               totalPages: 0
 *               hasNextPage: false
 *               hasPreviousPage: false
 *               facets:
 *                 status:
 *                   Active: 5
 *                   Completed: 12
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/search/suggest:
 *   get:
 *     tags: [Search]
 *     summary: Completion suggestions for a given prefix
 *     parameters:
 *       - name: q
 *         in: query
 *         required: true
 *         description: Prefix to complete
 *         schema:
 *           type: string
 *           example: "des"
 *       - name: size
 *         in: query
 *         description: Max suggestions to return (default 5, max 20)
 *         schema:
 *           type: integer
 *           default: 5
 *           maximum: 20
 *     responses:
 *       200:
 *         description: Suggestions list
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 suggestions:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       text:
 *                         type: string
 *                       score:
 *                         type: number
 *             example:
 *               suggestions:
 *                 - text: "design"
 *                   score: 1.5
 *                 - text: "desktop app"
 *                   score: 1.2
 *       400:
 *         description: Missing query parameter q
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/search/analytics:
 *   get:
 *     tags: [Search]
 *     summary: Search analytics — top queries, zero-result queries, total count (admin only)
 *     security:
 *       - AdminApiKey: []
 *     responses:
 *       200:
 *         description: Search analytics data
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 totalSearches:
 *                   type: integer
 *                 topQueries:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       query:
 *                         type: string
 *                       count:
 *                         type: integer
 *                 zeroResultQueries:
 *                   type: array
 *                   items:
 *                     type: string
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/search/reindex:
 *   post:
 *     tags: [Search]
 *     summary: Rebuild the Elasticsearch index from the database (admin only)
 *     description: |
 *       Admin-only governance operation. Supports idempotent retries via the
 *       `Idempotency-Key` header.
 *
 *       - Replaying the same key with the same payload returns the cached
 *         response and sets `Idempotent-Replayed: true`.
 *       - Reusing the same key with a different payload returns `422` with
 *         error code `IDEMPOTENCY_KEY_CONFLICT`.
 *       - Governance identifiers (`policyId`, `approvalId`, `disputeId`,
 *         `auditId`) are echoed in response headers and the response body so
 *         the decision can be traced across boundaries.
 *     security:
 *       - AdminApiKey: []
 *     parameters:
 *       - name: Idempotency-Key
 *         in: header
 *         required: false
 *         description: |
 *           Client-supplied idempotency key. Reusing a key with an identical
 *           payload replays the cached response; reusing it with a different
 *           payload returns 422 `IDEMPOTENCY_KEY_CONFLICT`.
 *         schema:
 *           type: string
 *           maxLength: 255
 *           example: "reindex-2024-12-01-0001"
 *       - name: X-Policy-Id
 *         in: header
 *         required: false
 *         description: Governance policy identifier governing this operation
 *         schema:
 *           type: string
 *       - name: X-Approval-Id
 *         in: header
 *         required: false
 *         description: Governance approval identifier authorizing this operation
 *         schema:
 *           type: string
 *       - name: X-Dispute-Id
 *         in: header
 *         required: false
 *         description: Dispute identifier, when the operation is part of a dispute flow
 *         schema:
 *           type: string
 *       - name: X-Audit-Id
 *         in: header
 *         required: false
 *         description: Audit correlation identifier for the governance decision
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Reindex started or completed
 *         headers:
 *           Idempotent-Replayed:
 *             description: Present and `true` when the response was served from the idempotency cache
 *             schema:
 *               type: boolean
 *           X-Policy-Id:
 *             description: Governance policy identifier
 *             schema:
 *               type: string
 *           X-Approval-Id:
 *             description: Governance approval identifier
 *             schema:
 *               type: string
 *           X-Dispute-Id:
 *             description: Dispute identifier
 *             schema:
 *               type: string
 *           X-Audit-Id:
 *             description: Audit correlation identifier
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 indexed:
 *                   type: integer
 *                   description: Number of documents indexed
 *                 policyId:
 *                   type: string
 *                   description: Governance policy identifier
 *                 approvalId:
 *                   type: string
 *                   description: Governance approval identifier
 *                 disputeId:
 *                   type: string
 *                   description: Dispute identifier
 *                 auditId:
 *                   type: string
 *                   description: Audit correlation identifier
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       422:
 *         description: |
 *           Idempotency key conflict — the same `Idempotency-Key` was reused
 *           with a different request payload.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/Error'
 *                 - type: object
 *                   properties:
 *                     code:
 *                       type: string
 *                       enum: [IDEMPOTENCY_KEY_CONFLICT]
 *                     policyId:
 *                       type: string
 *                     approvalId:
 *                       type: string
 *                     disputeId:
 *                       type: string
 *                     auditId:
 *                       type: string
 *             example:
 *               error: "Idempotency key conflict"
 *               code: "IDEMPOTENCY_KEY_CONFLICT"
 *               policyId: "policy-001"
 *               approvalId: "approval-001"
 *               disputeId: "dispute-001"
 *               auditId: "audit-001"
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: |
 *           Dependency failure — the search index or governance dependency is
 *           unavailable. The operation is not applied and no data is lost; the
 *           request may be retried with the same `Idempotency-Key`.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/Error'
 *                 - type: object
 *                   properties:
 *                     code:
 *                       type: string
 *                       enum: [DEPENDENCY_UNAVAILABLE]
 *                     policyId:
 *                       type: string
 *                     approvalId:
 *                       type: string
 *                     disputeId:
 *                       type: string
 *                     auditId:
 *                       type: string
 *             example:
 *               error: "Search index dependency unavailable"
 *               code: "DEPENDENCY_UNAVAILABLE"
 *               policyId: "policy-001"
 *               approvalId: "approval-001"
 *               disputeId: "dispute-001"
 *               auditId: "audit-001"
 */
