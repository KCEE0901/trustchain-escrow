# API Middleware

This directory contains the Express middleware used by the Trustchain API. The middleware participates in KCEE Trustchain governance flows (dispute, approval, policy, and audit context) and must keep governance identifiers available at every boundary.

## Middleware modules

| File | Responsibility |
| --- | --- |
| `tenant.js` | Resolves the tenant context, validates tenant-scoped pagination parameters, and propagates governance identifiers. |
| `validation.js` | Request validation for policy/approval boundaries, including structured failure telemetry. |
| `version.js` | API version negotiation and dispute evidence retry/timeout semantics. |

## Governance identifier propagation

Every request that crosses a governance boundary carries the following identifiers. They are read from the incoming request (headers or body, depending on the endpoint) and are re-attached to the request context so downstream handlers and error responses can reference them:

- `policyId` — the policy being evaluated.
- `approvalId` — the approval record associated with the request.
- `disputeId` — the dispute record associated with the request.
- `auditId` — the audit trail correlation identifier.

Identifiers are normalized to trimmed strings. Missing identifiers are not invented; they are left `undefined` and reported as such in telemetry. Identifiers are echoed back in error payloads (`error.governance`) so operators can correlate a rejection with the originating governance record.

## Pagination and upper bounds (`tenant.js`)

Tenant-scoped list endpoints accept the following query parameters:

| Parameter | Type | Default | Maximum |
| --- | --- | --- | --- |
| `limit` | integer | `50` | `200` |
| `offset` | integer | `0` | `1000000` |

- Values are parsed as base-10 integers. Non-numeric, negative, or non-integer values are rejected with `400 Bad Request` using the standard error envelope (`{ error: { code, message, governance } }`).
- Values above the maximum are clamped to the maximum rather than rejected, and the clamp is recorded in the request context (`req.pagination.clamped = true`) so handlers and telemetry can observe it.
- The resolved pagination values are exposed on `req.pagination` as `{ limit, offset, clamped }`.

## Request validation and failure telemetry (`validation.js`)

Validation failures return `400 Bad Request` with the standard error envelope. Each failure includes:

- `error.code` — a stable machine-readable code (for example `VALIDATION_FAILED`).
- `error.message` — a human-readable description.
- `error.governance` — the governance identifiers available at the boundary (`policyId`, `approvalId`, `disputeId`, `auditId`).
- `error.details` — field-level validation issues, when applicable.

Failure telemetry is emitted through the configured logger with the event name `validation.failure` and includes the governance identifiers, the request path, and the validation issue list. Telemetry emission is best-effort: a logger failure never changes the HTTP response and never swallows the validation error.

## Operator and governance responses on dependency failure

When authorization or a required dependency fails:

- **Authorization failure** — `403 Forbidden` with `error.code = "GOVERNANCE_FORBIDDEN"`. The response includes `error.governance` and a `recovery` hint describing the operator action (for example, re-submit with a valid approval identifier).
- **Dependency failure** — `503 Service Unavailable` with `error.code = "GOVERNANCE_DEPENDENCY_UNAVAILABLE"`. The response includes `error.governance`, `error.retryable = true`, and a `recovery` hint. The underlying dependency error is logged with the governance identifiers and is not leaked to the client.

In both cases the request is not silently dropped: the error is logged with the governance identifiers before the response is sent.

## Dispute evidence retry and timeout semantics (`version.js`)

Dispute evidence retrieval is bounded by explicit retry and timeout behavior:

- **Timeout** — each attempt is bounded by `EVIDENCE_TIMEOUT_MS` (default `5000`). A timed-out attempt is aborted and counted as a failed attempt.
- **Retries** — up to `EVIDENCE_MAX_RETRIES` (default `2`) retries are performed after the initial attempt, with exponential backoff starting at `EVIDENCE_RETRY_BASE_MS` (default `200`).
- **Exhaustion** — when all attempts fail, the middleware responds with `504 Gateway Timeout` (`error.code = "EVIDENCE_TIMEOUT"`) for timeout-only failures, or `503 Service Unavailable` (`error.code = "EVIDENCE_UNAVAILABLE"`) otherwise. Both responses include `error.governance`, `error.retryable = true`, and a `recovery` hint.
- **Telemetry** — each attempt emits `evidence.attempt` with the attempt number, outcome, and governance identifiers; exhaustion emits `evidence.exhausted`.

Retry and timeout behavior is deterministic and observable; no evidence payload is discarded without a corresponding error response and telemetry event.

## Error envelope

All middleware errors use the existing convention:

```json
{
  "error": {
    "code": "STRING_CODE",
    "message": "Human readable message",
    "governance": {
      "policyId": "…",
      "approvalId": "…",
      "disputeId": "…",
      "auditId": "…"
    },
    "retryable": false,
    "recovery": "Operator guidance, when applicable",
    "details": []
  }
}
```

Fields that do not apply to a given error are omitted. Existing status codes and error codes are preserved.