const swaggerJsdoc = require('swagger-jsdoc');

/**
 * Webhook Delivery SLA & Reliability
 *
 * Expected delivery latency (normal operation):
 * - p50: < 500ms from event emission to first delivery attempt
 * - p95: < 2s
 * - p99: < 5s
 *
 * Delivery states:
 * - normal: endpoint healthy, deliveries succeed on the first attempt.
 * - degraded: elevated latency or intermittent failures; retries are in progress.
 *   The circuit breaker may be half-open while probing recovery.
 * - paused: circuit breaker is open after repeated failures; deliveries are
 *   suspended until the cooldown elapses and a probe succeeds.
 *
 * Retry backoff:
 * Failed deliveries are retried with exponential backoff and jitter.
 * Attempt 1: immediate
 * Attempt 2: ~30s
 * Attempt 3: ~2m
 * Attempt 4: ~10m
 * Attempt 5: ~1h (final attempt)
 * After the final attempt the delivery is marked as failed and surfaced via
 * the webhook status endpoint.
 *
 * Circuit breaker:
 * - closed: normal delivery; failures are counted.
 * - open: after the failure threshold is exceeded, deliveries are paused for
 *   the cooldown window.
 * - half-open: after cooldown, a limited number of probe deliveries are allowed;
 *   success closes the breaker, failure reopens it.
 *
 * Status inspection:
 * Use GET /api/webhooks/:id/status to inspect the current delivery state,
 * recent attempts, and the circuit breaker state for a webhook.
 */

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Webhook API',
      version: '1.0.0',
      description:
        'Webhook delivery API. See the module documentation for latency SLA, ' +
        'retry backoff, circuit breaker behavior, and status inspection.',
    },
    servers: [
      {
        url: '/api',
      },
    ],
    components: {
      schemas: {
        GovernanceContext: {
          type: 'object',
          description:
            'Trustchain governance context carried across policy, approval, ' +
            'dispute, and audit boundaries.',
          properties: {
            policyId: {
              type: 'string',
              description: 'Identifier of the governance policy applied.',
              example: 'policy_123',
            },
            approvalId: {
              type: 'string',
              description: 'Identifier of the approval decision.',
              example: 'approval_456',
            },
            disputeId: {
              type: 'string',
              description: 'Identifier of the related dispute, if any.',
              example: 'dispute_789',
            },
            auditId: {
              type: 'string',
              description: 'Identifier of the audit trail entry.',
              example: 'audit_012',
            },
          },
        },
        GovernanceError: {
          type: 'object',
          description:
            'Error response returned when a governance boundary rejects or ' +
            'fails to process a request. Includes audit and telemetry metadata.',
          properties: {
            code: {
              type: 'string',
              description: 'Machine-readable governance error code.',
              example: 'GOVERNANCE_FORBIDDEN',
            },
            message: {
              type: 'string',
              description: 'Human-readable error description.',
              example: 'Approval is required before this action can proceed.',
            },
            auditId: {
              type: 'string',
              description: 'Audit trail identifier for this failure.',
              example: 'audit_012',
            },
            policyId: {
              type: 'string',
              description: 'Governance policy identifier, when available.',
              example: 'policy_123',
            },
            approvalId: {
              type: 'string',
              description: 'Approval identifier, when available.',
              example: 'approval_456',
            },
            disputeId: {
              type: 'string',
              description: 'Dispute identifier, when available.',
              example: 'dispute_789',
            },
            telemetry: {
              type: 'object',
              description: 'Failure telemetry metadata for operators.',
              properties: {
                requestId: { type: 'string' },
                timestamp: { type: 'string', format: 'date-time' },
                dependency: { type: 'string' },
              },
            },
          },
          required: ['code', 'message'],
        },
      },
      parameters: {
        PolicyId: {
          name: 'policyId',
          in: 'header',
          required: false,
          description: 'Governance policy identifier for the request boundary.',
          schema: { type: 'string' },
        },
        ApprovalId: {
          name: 'approvalId',
          in: 'header',
          required: false,
          description: 'Approval identifier for the request boundary.',
          schema: { type: 'string' },
        },
        DisputeId: {
          name: 'disputeId',
          in: 'header',
          required: false,
          description: 'Dispute identifier for the request boundary.',
          schema: { type: 'string' },
        },
        AuditId: {
          name: 'auditId',
          in: 'header',
          required: false,
          description: 'Audit trail identifier for the request boundary.',
          schema: { type: 'string' },
        },
      },
      responses: {
        GovernanceUnauthorized: {
          description: 'Unauthorized: missing or invalid credentials.',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/GovernanceError' },
              example: {
                code: 'GOVERNANCE_UNAUTHORIZED',
                message: 'Authentication is required.',
                auditId: 'audit_012',
              },
            },
          },
        },
        GovernanceForbidden: {
          description:
            'Forbidden: caller is not authorized for this governance action.',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/GovernanceError' },
              example: {
                code: 'GOVERNANCE_FORBIDDEN',
                message: 'Approval is required before this action can proceed.',
                policyId: 'policy_123',
                approvalId: 'approval_456',
                auditId: 'audit_012',
              },
            },
          },
        },
        GovernanceConflict: {
          description:
            'Conflict: request conflicts with current governance state.',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/GovernanceError' },
              example: {
                code: 'GOVERNANCE_CONFLICT',
                message: 'A dispute is already open for this payment.',
                disputeId: 'dispute_789',
                auditId: 'audit_012',
              },
            },
          },
        },
        GovernanceUnprocessableEntity: {
          description:
            'Unprocessable Entity: request validation failed at the governance boundary.',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/GovernanceError' },
              example: {
                code: 'GOVERNANCE_VALIDATION_FAILED',
                message: 'Invalid governance context supplied.',
                auditId: 'audit_012',
              },
            },
          },
        },
        GovernanceServiceUnavailable: {
          description:
            'Service Unavailable: a governance dependency failed. Operators ' +
            'should inspect telemetry and retry after recovery.',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/GovernanceError' },
              example: {
                code: 'GOVERNANCE_DEPENDENCY_UNAVAILABLE',
                message: 'Governance dependency is temporarily unavailable.',
                auditId: 'audit_012',
                telemetry: {
                  requestId: 'req_abc',
                  timestamp: '2024-01-01T00:00:00.000Z',
                  dependency: 'trustchain-policy-service',
                },
              },
            },
          },
        },
      },
    },
  },
  apis: [
    './backend/api/routes/*.js',
    './backend/api/controllers/*.js',
    './backend/api/docs/paths/*.js',
  ],
};

const swaggerSpec = swaggerJsdoc(options);

module.exports = swaggerSpec;
