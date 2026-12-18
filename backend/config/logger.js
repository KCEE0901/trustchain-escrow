/**
 * Structured JSON logging (Winston) with optional daily file rotation.
 *
 * Env:
 *   LOG_LEVEL              — debug | info | warn | error (default: info prod, debug dev)
 *   LOG_FILE_ENABLED       — set "true" to write rotated files under LOG_DIR
 *   LOG_DIR                — directory for rotated logs (default: logs)
 *   LOG_MAX_SIZE           — max size per file before rotate (default: 20m)
 *   LOG_MAX_FILES          — retention, e.g. 14d (default: 14d)
 *   LOG_SERVICE_NAME       — default meta.service (default: stellar-trust-escrow-api)
 *   LOG_AGGREGATOR_URL     — optional HTTPS URL; Winston HTTP transport POSTs JSON logs
 *   LOG_AGGREGATOR_TOKEN   — optional Bearer token for LOG_AGGREGATOR_URL
 *
 * Aggregation: stdout JSON lines are compatible with Docker/Kubernetes log drivers,
 * Fluent Bit, Vector, Datadog Agent, CloudWatch Logs, etc., without extra code.
 */

import 'dotenv/config';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');

const isProd = process.env.NODE_ENV === 'production';
const level = process.env.LOG_LEVEL || (isProd ? 'info' : 'debug');

const serviceName = process.env.LOG_SERVICE_NAME || 'stellar-trust-escrow-api';
const environment = process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development';

/** @type {AsyncLocalStorage<{ requestId: string }>} */
export const requestContext = new AsyncLocalStorage();

/**
 * Correlation id of the current request or job, if any.
 * @returns {string|undefined}
 */
export const getCorrelationId = () => requestContext.getStore()?.correlationId;

/**
 * Run fn with the given correlation id in context so logs emitted by queue
 * workers carry the id of the HTTP request that enqueued the job.
 */
export const runWithCorrelation = (correlationId, fn) => {
  if (typeof fn !== 'function') {
    throw new TypeError('runWithCorrelation: fn must be a function');
  }
  if (correlationId === undefined || correlationId === null || correlationId === '') return fn();
  if (typeof correlationId !== 'string' || correlationId.length > MAX_ID_LENGTH) {
    reportLoggerFailure('invalid_correlation_id', { receivedType: typeof correlationId });
    return fn();
  }
  return requestContext.run({ ...requestContext.getStore(), correlationId }, fn);
};

const MAX_ID_LENGTH = 128;

/** Governance identifiers that must stay attached to logs at each boundary. */
const GOVERNANCE_ID_KEYS = ['policyId', 'approvalId', 'disputeId', 'auditId'];

/**
 * Failure telemetry for the logger itself. Writes structured JSON to stderr so a
 * logging failure (bad input, transport error) is never silently dropped and
 * cannot recurse into the failing transport.
 * @param {string} reason
 * @param {Record<string, unknown>} [details]
 */
function reportLoggerFailure(reason, details = {}) {
  process.stderr.write(
    `${JSON.stringify({
      level: 'error',
      message: 'logger.failure',
      reason,
      service: serviceName,
      environment,
      timestamp: new Date().toISOString(),
      ...details,
    })}\n`,
  );
}

const baseMeta = () => ({
  service: serviceName,
  environment,
});

const jsonFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.errors({ stack: true }),
  winston.format((info) => {
    const ctx = requestContext.getStore();
    if (ctx?.requestId) Object.assign(info, { requestId: ctx.requestId });
    if (ctx?.correlationId) Object.assign(info, { correlationId: ctx.correlationId });
    return info;
  })(),
  winston.format.json(),
);

const transports = [
  new winston.transports.Console({
    level,
    format: jsonFormat,
    handleExceptions: true,
    handleRejections: true,
  }),
];

const fileEnabled = String(process.env.LOG_FILE_ENABLED || '').toLowerCase() === 'true';
const logDir = process.env.LOG_DIR || path.join(rootDir, 'logs');

if (fileEnabled) {
  fs.mkdirSync(logDir, { recursive: true });
  transports.push(
    new DailyRotateFile({
      dirname: logDir,
      filename: 'app-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      zippedArchive: true,
      maxSize: process.env.LOG_MAX_SIZE || '20m',
      maxFiles: process.env.LOG_MAX_FILES || '14d',
      level,
      format: jsonFormat,
    }),
    new DailyRotateFile({
      dirname: logDir,
      filename: 'error-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      zippedArchive: true,
      maxSize: process.env.LOG_MAX_SIZE || '20m',
      maxFiles: process.env.LOG_MAX_FILES || '14d',
      level: 'error',
      format: jsonFormat,
    }),
  );
}

const aggregatorUrl = process.env.LOG_AGGREGATOR_URL?.trim();
if (aggregatorUrl) {
  try {
    const u = new URL(aggregatorUrl);
    const ssl = u.protocol === 'https:';
    const port = u.port ? Number(u.port) : ssl ? 443 : 80;
    const headers = {};
    if (process.env.LOG_AGGREGATOR_TOKEN) {
      headers.Authorization = `Bearer ${process.env.LOG_AGGREGATOR_TOKEN}`;
    }
    const logPath = `${u.pathname || '/'}${u.search || ''}`;
    transports.push(
      new winston.transports.Http({
        host: u.hostname,
        port,
        path: logPath,
        ssl,
        level,
        format: jsonFormat,
        headers: Object.keys(headers).length ? headers : undefined,
      }),
    );
  } catch {
    reportLoggerFailure('invalid_log_aggregator_url', {
      detail: 'Invalid LOG_AGGREGATOR_URL — skipping HTTP transport',
    });
  }
}

export const logger = winston.createLogger({
  level,
  defaultMeta: baseMeta(),
  transports,
  exitOnError: false,
});

// Surface transport failures (disk full, aggregator unreachable, ...) as telemetry.
logger.on('error', (err) => {
  reportLoggerFailure('transport_error', { error: err?.message });
});

/**
 * Logger for the current HTTP request (includes requestId when in request context).
 */
export function getLogger() {
  return logger;
}

/**
 * Child logger for background modules (indexer, email, websocket, etc.).
 * @param {string} module
 */
export function createModuleLogger(module) {
  if (typeof module !== 'string' || module.trim() === '' || module.length > MAX_ID_LENGTH) {
    reportLoggerFailure('invalid_module_name', { receivedType: typeof module });
    return logger.child({ module: 'unknown' });
  }
  return logger.child({ module });
}

/**
 * Log controller failures with stack trace (use inside catch blocks).
 * @param {string} operation — e.g. escrow.listEscrows
 * @param {unknown} err
 * @param {import('express').Request} [req]
 */
export function logControllerError(operation, err, req) {
  const e = err instanceof Error ? err : new Error(String(err));
  const validOperation = typeof operation === 'string' && operation.trim() !== '';
  if (!validOperation) {
    reportLoggerFailure('invalid_operation', { receivedType: typeof operation });
  }
  logger.error({
    message: validOperation ? operation : 'unknown.operation',
    error: e.message,
    stack: e.stack,
    method: req?.method,
    path: req?.path,
    requestId: requestContext.getStore()?.requestId,
    ...pickGovernanceIds(req?.params),
  });
}

/**
 * Pick policy / approval / dispute / audit identifiers from a source object.
 * @param {Record<string, unknown>} [source]
 * @returns {Record<string, string>}
 */
function pickGovernanceIds(source) {
  const ids = {};
  if (!source || typeof source !== 'object') return ids;
  for (const key of GOVERNANCE_ID_KEYS) {
    const value = source[key];
    if (typeof value === 'string' && value !== '' && value.length <= MAX_ID_LENGTH) {
      ids[key] = value;
    }
  }
  return ids;
}

const AUDIT_OUTCOMES = new Set(['approved', 'rejected', 'recovered', 'failed']);

/**
 * Assert that an audit record carries the authorization and governance context
 * required to be attributable. Throws a TypeError describing the first gap.
 *
 * @param {{ action?: string, actor?: string, outcome?: string, policyId?: string,
 *           approvalId?: string, disputeId?: string, auditId?: string }} ctx
 */
export function assertAuditContext(ctx) {
  if (!ctx || typeof ctx !== 'object') {
    throw new TypeError('audit context must be an object');
  }
  if (typeof ctx.action !== 'string' || ctx.action.trim() === '') {
    throw new TypeError('audit context requires a non-empty action');
  }
  if (typeof ctx.actor !== 'string' || ctx.actor.trim() === '') {
    throw new TypeError('audit context requires an authorized actor');
  }
  if (!AUDIT_OUTCOMES.has(ctx.outcome)) {
    throw new TypeError(`audit outcome must be one of: ${[...AUDIT_OUTCOMES].join(', ')}`);
  }
  if (!GOVERNANCE_ID_KEYS.some((key) => typeof ctx[key] === 'string' && ctx[key] !== '')) {
    throw new TypeError(`audit context requires at least one of: ${GOVERNANCE_ID_KEYS.join(', ')}`);
  }
}

/**
 * Write a governance audit event. The context is asserted first; an invalid
 * record is reported as a rejected audit event (never silently dropped).
 *
 * @param {object} ctx see assertAuditContext
 * @returns {boolean} true when the audit event was recorded as valid
 */
export function logAuditEvent(ctx) {
  try {
    assertAuditContext(ctx);
  } catch (err) {
    logger.error({
      message: 'audit.rejected',
      error: err.message,
      requestId: requestContext.getStore()?.requestId,
      ...pickGovernanceIds(ctx),
    });
    return false;
  }
  logger.info({
    message: 'audit.event',
    action: ctx.action,
    actor: ctx.actor,
    outcome: ctx.outcome,
    requestId: requestContext.getStore()?.requestId,
    ...pickGovernanceIds(ctx),
  });
  return true;
}

export default logger;
