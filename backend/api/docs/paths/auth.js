/**
 * @openapi
 * /api/auth/register:
 *   post:
 *     tags: [Auth]
 *     summary: Register a new user
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 example: user@example.com
 *               password:
 *                 type: string
 *                 format: password
 *                 minLength: 8
 *                 example: "S3cur3P@ss!"
 *           examples:
 *             basic:
 *               summary: Minimal registration
 *               value: { email: "user@example.com", password: "S3cur3P@ss!" }
 *     responses:
 *       201:
 *         description: User created — returns JWT tokens
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Tokens'
 *       400:
 *         description: Validation error or user already exists
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             examples:
 *               alreadyExists:
 *                 value: { error: "User already exists" }
 *               missingFields:
 *                 value: { error: "Email and password are required" }
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *
 * /api/auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Authenticate and obtain JWT tokens
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 example: user@example.com
 *               password:
 *                 type: string
 *                 format: password
 *                 example: "S3cur3P@ss!"
 *     responses:
 *       200:
 *         description: Login successful
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Tokens'
 *       400:
 *         description: Missing credentials
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Invalid credentials
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             examples:
 *               invalidCredentials:
 *                 value: { error: "Invalid credentials" }
 *               governanceRejected:
 *                 summary: Standard error envelope with governance identifiers
 *                 value:
 *                   error: "Invalid credentials"
 *                   code: "AUTH_INVALID_CREDENTIALS"
 *                   policyId: "policy-123"
 *                   approvalId: "approval-456"
 *                   disputeId: "dispute-789"
 *                   auditId: "audit-012"
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Authentication dependency unavailable (standard error envelope)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: "Authentication dependency unavailable"
 *               code: "AUTH_DEPENDENCY_UNAVAILABLE"
 *               policyId: "policy-123"
 *               approvalId: "approval-456"
 *               disputeId: "dispute-789"
 *               auditId: "audit-012"
 *
 * /api/auth/refresh:
 *   post:
 *     tags: [Auth]
 *     summary: Refresh access token using a valid refresh token
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [refreshToken]
 *             properties:
 *               refreshToken:
 *                 type: string
 *                 example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
 *     responses:
 *       200:
 *         description: New access token issued
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 accessToken:
 *                   type: string
 *       401:
 *         description: Refresh token missing, expired, or invalid
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             examples:
 *               invalidRefreshToken:
 *                 value: { error: "Invalid refresh token" }
 *               governanceRejected:
 *                 summary: Standard error envelope with governance identifiers
 *                 value:
 *                   error: "Invalid refresh token"
 *                   code: "AUTH_INVALID_REFRESH_TOKEN"
 *                   policyId: "policy-123"
 *                   approvalId: "approval-456"
 *                   disputeId: "dispute-789"
 *                   auditId: "audit-012"
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Authentication dependency unavailable (standard error envelope)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: "Authentication dependency unavailable"
 *               code: "AUTH_DEPENDENCY_UNAVAILABLE"
 *               policyId: "policy-123"
 *               approvalId: "approval-456"
 *               disputeId: "dispute-789"
 *               auditId: "audit-012"
 *
 * /api/auth/logout:
 *   post:
 *     tags: [Auth]
 *     summary: Invalidate the current refresh token
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [refreshToken]
 *             properties:
 *               refreshToken:
 *                 type: string
 *     responses:
 *       200:
 *         description: Logged out successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "Logged out successfully"
 *       400:
 *         description: Refresh token required
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         description: Authentication dependency unavailable (standard error envelope)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: "Authentication dependency unavailable"
 *               code: "AUTH_DEPENDENCY_UNAVAILABLE"
 *               policyId: "policy-123"
 *               approvalId: "approval-456"
 *               disputeId: "dispute-789"
 *               auditId: "audit-012"
 *
 * components:
 *   schemas:
 *     Error:
 *       type: object
 *       description: >-
 *         Standard error envelope returned by authentication middleware. Governance
 *         identifiers (policyId, approvalId, disputeId, auditId) are echoed when
 *         available so operators can trace rejection and recovery decisions.
 *       required: [error]
 *       properties:
 *         error:
 *           type: string
 *           description: Human-readable error message
 *         code:
 *           type: string
 *           description: Machine-readable error code (e.g. AUTH_DEPENDENCY_UNAVAILABLE)
 *         policyId:
 *           type: string
 *           description: Governance policy identifier, when applicable
 *         approvalId:
 *           type: string
 *           description: Governance approval identifier, when applicable
 *         disputeId:
 *           type: string
 *           description: Governance dispute identifier, when applicable
 *         auditId:
 *           type: string
 *           description: Audit trail identifier, when applicable
 */
