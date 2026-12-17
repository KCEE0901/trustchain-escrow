import prisma from '../../lib/prisma.js';
import { DEFAULT_TENANT_SLUG, runWithTenantContext } from '../../lib/tenantContext.js';

export const PAGINATION_DEFAULTS = Object.freeze({ page: 1, limit: 20, offset: 0 });
export const PAGINATION_LIMITS = Object.freeze({ maxLimit: 100, maxOffset: 100000 });

const GOVERNANCE_ID_HEADERS = Object.freeze({
  policyId: 'x-policy-id',
  approvalId: 'x-approval-id',
  disputeId: 'x-dispute-id',
  auditId: 'x-audit-id',
});

function firstHeaderValue(value) {
  if (Array.isArray(value)) return value[0];
  return value;
}

function readGovernanceId(req, key) {
  const headerName = GOVERNANCE_ID_HEADERS[key];
  const fromHeader = firstHeaderValue(req.headers?.[headerName]);
  const fromQuery = req.query?.[key];
  const raw = fromHeader ?? fromQuery;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

// Extracts policy, approval, dispute, and audit identifiers so they remain
// available at every governance boundary (validation, authorization, telemetry).
export function extractGovernanceContext(req) {
  return {
    policyId: readGovernanceId(req, 'policyId'),
    approvalId: readGovernanceId(req, 'approvalId'),
    disputeId: readGovernanceId(req, 'disputeId'),
    auditId: readGovernanceId(req, 'auditId'),
  };
}

function parseBoundedInt(raw, { name, min, max, fallback }) {
  if (raw === undefined || raw === null || raw === '') return { value: fallback };
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    return { error: `${name} must be a non-negative integer` };
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { error: `${name} must be between ${min} and ${max}` };
  }
  return { value };
}

// Parses page/limit/offset with safe defaults and hard upper bounds. Invalid
// values are rejected explicitly instead of being silently truncated.
export function parseTenantPagination(query = {}) {
  const page = parseBoundedInt(query.page, {
    name: 'page', min: 1, max: PAGINATION_LIMITS.maxOffset, fallback: PAGINATION_DEFAULTS.page,
  });
  if (page.error) return { error: page.error };

  const limit = parseBoundedInt(query.limit, {
    name: 'limit', min: 1, max: PAGINATION_LIMITS.maxLimit, fallback: PAGINATION_DEFAULTS.limit,
  });
  if (limit.error) return { error: limit.error };

  const offset = parseBoundedInt(query.offset, {
    name: 'offset', min: 0, max: PAGINATION_LIMITS.maxOffset,
    fallback: (page.value - 1) * limit.value,
  });
  if (offset.error) return { error: offset.error };

  return { page: page.value, limit: limit.value, offset: offset.value };
}

function emitGovernanceTelemetry(event, details) {
  const payload = {
    event,
    timestamp: new Date().toISOString(),
    ...details,
  };
  // Structured telemetry for operator/governance review; never throws.
  try {
    console.error(JSON.stringify(payload));
  } catch {
    // Telemetry must not mask the original failure.
  }
}
=======


// A precedence list must include each supported selector once. If more than one
// header is supplied, one deterministic order is used instead of a database OR.
export function validateTenantResolutionConfiguration(env = process.env) {
  const raw = env.TENANT_RESOLUTION_PRECEDENCE ?? 'id,slug,host';
  const precedence = raw.split(',').map((part) => part.trim());
  if (precedence.length !== 3 || new Set(precedence).size !== 3 ||
      precedence.some((key) => !['id', 'slug', 'host'].includes(key))) {
    throw new Error('TENANT_RESOLUTION_PRECEDENCE must contain id,slug,host exactly once each');
  }
  const fallback = env.ALLOW_DEFAULT_TENANT_FALLBACK;
  if (fallback !== undefined && !['true', 'false'].includes(fallback)) {
    throw new Error('ALLOW_DEFAULT_TENANT_FALLBACK must be true or false');
  }
  return { precedence };
}

export function isDefaultTenantFallbackAllowed() {
  validateTenantResolutionConfiguration();
  if (process.env.ALLOW_DEFAULT_TENANT_FALLBACK !== undefined) {
    return process.env.ALLOW_DEFAULT_TENANT_FALLBACK === 'true';
  }
  return process.env.NODE_ENV !== 'production';
}

function extractHostname(req) {
  const forwardedHost = req.headers['x-forwarded-host'];
  const rawHost = Array.isArray(forwardedHost)
    ? forwardedHost[0]
    : forwardedHost || req.headers.host;

  if (!rawHost) return null;

  return rawHost.split(',')[0].trim().split(':')[0].toLowerCase();
}

async function findTenant(req) {
  const { precedence } = validateTenantResolutionConfiguration();
  const tenantId = req.headers['x-tenant-id'];
  const tenantSlug = req.headers['x-tenant-slug'];
  const hostname = extractHostname(req);
  const candidates = {
    id: typeof tenantId === 'string' && tenantId.trim() ? { id: tenantId.trim() } : null,
    slug: typeof tenantSlug === 'string' && tenantSlug.trim()
      ? { slug: tenantSlug.trim().toLowerCase() } : null,
    host: hostname && hostname !== 'localhost' && hostname !== '127.0.0.1'
      ? { domains: { has: hostname } } : null,
  };
  const select = {
    id: true, slug: true, name: true, status: true, domains: true,
    branding: true, configuration: true, metadata: true,
    createdAt: true, updatedAt: true,
  };
  for (const source of precedence) {
    if (!candidates[source]) continue;
    // An explicit higher-priority selector must not silently degrade to a lower one.
    return prisma.tenant.findFirst({ where: candidates[source], select });
  }
  if (!isDefaultTenantFallbackAllowed()) return undefined;
  return prisma.tenant.findFirst({
    where: { slug: DEFAULT_TENANT_SLUG }, select,
  });
}

export default async function tenantMiddleware(req, res, next) {
  const governanceContext = extractGovernanceContext(req);
  req.governanceContext = governanceContext;
  res.locals.governanceContext = governanceContext;

  try {
    const pagination = parseTenantPagination(req.query);
    if (pagination.error) {
      emitGovernanceTelemetry('tenant.pagination.invalid', {
        reason: pagination.error,
        path: req.originalUrl ?? req.url,
        ...governanceContext,
      });
      return res.status(400).json({
        error: pagination.error,
        code: 'INVALID_PAGINATION',
        governance: governanceContext,
      });
    }
    req.pagination = pagination;
    res.locals.pagination = pagination;

    const tenant = await findTenant(req);

    if (tenant === undefined) {
      emitGovernanceTelemetry('tenant.resolution.missing', {
        path: req.originalUrl ?? req.url,
        ...governanceContext,
      });
      return res.status(400).json({ error: 'Tenant identifier required' });
    }

    if (!tenant) {
      emitGovernanceTelemetry('tenant.resolution.not_found', {
        path: req.originalUrl ?? req.url,
        ...governanceContext,
      });
      return res.status(404).json({ error: 'Tenant not found' });
    }

    if (tenant.status !== 'active') {
      emitGovernanceTelemetry('tenant.authorization.rejected', {
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        tenantStatus: tenant.status,
        path: req.originalUrl ?? req.url,
        ...governanceContext,
      });
      return res.status(403).json({ error: 'Tenant is not active' });
    }

    req.tenant = tenant;
    res.locals.tenant = tenant;
    res.setHeader('X-Tenant-Slug', tenant.slug);

    return runWithTenantContext(tenant, () => next());
  } catch (err) {
    emitGovernanceTelemetry('tenant.dependency.failure', {
      reason: err?.message ?? 'unknown',
      path: req.originalUrl ?? req.url,
      ...governanceContext,
    });
    return next(err);
  }
}
