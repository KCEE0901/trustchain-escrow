/**
 * @openapi
 * /api/relayer/execute:
 *   post:
 *     tags: [Relayer]
 *     summary: Execute a meta-transaction (gasless interaction)
 *     description: |
 *       Submits a meta-transaction to the Stellar network on behalf of the user.
 *       The relayer pays the transaction fee, enabling gasless interactions with the escrow contract.
 *       Governance context (policy, approval, dispute, and audit identifiers) is preserved at
 *       every boundary so authorization decisions and rejections remain auditable.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [metaTx]
 *             properties:
 *               metaTx:
 *                 type: object
 *                 description: Signed meta-transaction payload
 *               feeDelegation:
 *                 type: object
 *                 description: Optional fee delegation parameters
 *               policyId:
 *                 type: string
 *                 description: Governance policy identifier governing this execution
 *                 example: "policy_123"
 *               approvalId:
 *                 type: string
 *                 description: Approval identifier authorizing this execution
 *                 example: "approval_456"
 *               disputeId:
 *                 type: string
 *                 description: Dispute identifier when the execution is part of a dispute flow
 *                 example: "dispute_789"
 *               auditId:
 *                 type: string
 *                 description: Caller-supplied audit correlation identifier
 *                 example: "audit_abc"
 *           examples:
 *             execute:
 *               summary: Execute a meta-transaction
 *               value:
 *                 metaTx:
 *                   nonce: 1
 *                   signature: "abc123..."
 *                   callData: "..."
 *                 policyId: "policy_123"
 *                 approvalId: "approval_456"
 *                 auditId: "audit_abc"
 *     responses:
 *       200:
 *         description: Meta-transaction executed successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 transactionHash:
 *                   type: string
 *                   example: "abc123def456..."
 *                 ledger:
 *                   type: integer
 *                   example: 1234567
 *                 nonce:
 *                   type: integer
 *                   example: 1
 *                 auditId:
 *                   type: string
 *                   description: Audit correlation identifier for this execution
 *                   example: "audit_abc"
 *       400:
 *         description: Invalid meta-transaction or execution failed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 error:
 *                   type: string
 *                 nonce:
 *                   type: integer
 *                 auditId:
 *                   type: string
 *                   description: Audit correlation identifier for the rejected execution
 *                   example: "audit_abc"
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       409:
 *         $ref: '#/components/responses/Conflict'
 *       422:
 *         $ref: '#/components/responses/UnprocessableEntity'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 *
 * /api/relayer/fee-estimate:
 *   post:
 *     tags: [Relayer]
 *     summary: Estimate the fee for a meta-transaction
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [metaTx]
 *             properties:
 *               metaTx:
 *                 type: object
 *                 description: Meta-transaction payload to estimate fee for
 *               policyId:
 *                 type: string
 *                 description: Governance policy identifier governing this estimate
 *                 example: "policy_123"
 *               approvalId:
 *                 type: string
 *                 description: Approval identifier authorizing this estimate
 *                 example: "approval_456"
 *               disputeId:
 *                 type: string
 *                 description: Dispute identifier when the estimate is part of a dispute flow
 *                 example: "dispute_789"
 *               auditId:
 *                 type: string
 *                 description: Caller-supplied audit correlation identifier
 *                 example: "audit_abc"
 *     responses:
 *       200:
 *         description: Fee estimate
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 estimatedFee:
 *                   type: string
 *                   description: Estimated fee in stroops
 *                   example: "100"
 *                 feeToken:
 *                   type: string
 *                   example: "XLM"
 *                 unit:
 *                   type: string
 *                   example: "stroops"
 *                 auditId:
 *                   type: string
 *                   description: Audit correlation identifier for this estimate
 *                   example: "audit_abc"
 *       400:
 *         description: Missing meta-transaction data
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       409:
 *         $ref: '#/components/responses/Conflict'
 *       422:
 *         $ref: '#/components/responses/UnprocessableEntity'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 *
 * /api/relayer/status:
 *   get:
 *     tags: [Relayer]
 *     summary: Get relayer service status
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Relayer status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "active"
 *                 network:
 *                   type: string
 *                   example: "testnet"
 *                 contractId:
 *                   type: string
 *                   example: "CABC...XYZ"
 *                 relayerAddress:
 *                   type: string
 *                   example: "GABC...XYZ"
 *                 auditId:
 *                   type: string
 *                   description: Audit correlation identifier for this status check
 *                   example: "audit_abc"
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       409:
 *         $ref: '#/components/responses/Conflict'
 *       422:
 *         $ref: '#/components/responses/UnprocessableEntity'
 *       500:
 *         $ref: '#/components/responses/InternalError'
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 */

/**
 * Regression assertion for the relayer governance contract (#866).
 * Ensures every relayer operation documents authorization (security) and
 * audit/governance identifiers so rejections and dependency failures remain auditable.
 */
const RELAYER_GOVERNANCE_OPERATIONS = [
  '/api/relayer/execute',
  '/api/relayer/fee-estimate',
  '/api/relayer/status',
];

const RELAYER_GOVERNANCE_RESPONSES = ['401', '403', '409', '422', '503'];

function assertRelayerGovernanceContract(spec) {
  const paths = (spec && spec.paths) || {};
  const failures = [];

  for (const operationPath of RELAYER_GOVERNANCE_OPERATIONS) {
    const pathItem = paths[operationPath];
    if (!pathItem) {
      failures.push(`${operationPath}: operation missing from OpenAPI spec`);
      continue;
    }

    const operation = pathItem.post || pathItem.get;
    if (!operation) {
      failures.push(`${operationPath}: no post/get operation defined`);
      continue;
    }

    if (!Array.isArray(operation.security) || operation.security.length === 0) {
      failures.push(`${operationPath}: missing security requirement`);
    }

    const responses = operation.responses || {};
    for (const status of RELAYER_GOVERNANCE_RESPONSES) {
      if (!responses[status]) {
        failures.push(`${operationPath}: missing ${status} governance response`);
      }
    }

    const requestSchema =
      operation.requestBody &&
      operation.requestBody.content &&
      operation.requestBody.content['application/json'] &&
      operation.requestBody.content['application/json'].schema;
    const responseSchema =
      responses['200'] &&
      responses['200'].content &&
      responses['200'].content['application/json'] &&
      responses['200'].content['application/json'].schema;

    if (requestSchema && requestSchema.properties && !requestSchema.properties.auditId) {
      failures.push(`${operationPath}: request schema missing auditId`);
    }
    if (responseSchema && responseSchema.properties && !responseSchema.properties.auditId) {
      failures.push(`${operationPath}: response schema missing auditId`);
    }
  }

  return failures;
}

module.exports = { assertRelayerGovernanceContract, RELAYER_GOVERNANCE_OPERATIONS };
