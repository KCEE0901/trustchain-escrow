/**
 * OpenAPI route coverage helpers.
 *
 * Statically collects the method/path pairs registered on the Express app
 * (server.js mounts + api/routes/*.js) and compares them with the paths
 * documented under api/docs/paths, so undocumented endpoints are caught
 * without booting the server.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import swaggerJsdoc from 'swagger-jsdoc';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** Convert an Express path (`/:id`) to OpenAPI form (`/{id}`) without a trailing slash. */
export const normalizePath = (p) =>
  p
    .replace(/\/+/g, '/')
    .replace(/:([A-Za-z0-9_]+)\??/g, '{$1}')
    .replace(/\/$/, '') || '/';

/** Extract `router.<method>('<path>'` registrations from a route module's source. */
export function parseRouterSource(source) {
  const re = new RegExp(`router\\.(${METHODS.join('|')})\\(\\s*['"\`]([^'"\`]+)['"\`]`, 'g');
  return [...source.matchAll(re)].map(([, method, routePath]) => ({ method, path: routePath }));
}

/** Map each `app.use('<prefix>', <router>)` in server.js to its route module file. */
export function parseMounts(serverSource) {
  const imports = new Map(
    [...serverSource.matchAll(/import\s+(\w+)\s+from\s+'\.\/api\/routes\/([^']+)'/g)].map(
      ([, name, file]) => [name, file],
    ),
  );
  return [...serverSource.matchAll(/app\.use\(\s*'([^']+)'\s*,\s*(\w+)\s*\)/g)]
    .filter(([, , name]) => imports.has(name))
    .map(([, prefix, name]) => ({ prefix, file: imports.get(name) }));
}

export function collectRegisteredRoutes(root = backendRoot) {
  const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const routes = [];
  for (const { prefix, file } of parseMounts(serverSource)) {
    const source = fs.readFileSync(path.join(root, 'api', 'routes', file), 'utf8');
    for (const r of parseRouterSource(source)) {
      routes.push({ method: r.method, path: normalizePath(`${prefix}/${r.path}`) });
    }
  }
  return routes;
}

export function collectDocumentedRoutes(root = backendRoot) {
  const spec = swaggerJsdoc({
    definition: { openapi: '3.0.0', info: { title: 'coverage', version: '0' } },
    apis: [path.join(root, 'api', 'docs', 'paths', '*.js')],
  });
  const documented = new Set();
  for (const [p, ops] of Object.entries(spec.paths || {})) {
    for (const method of Object.keys(ops)) {
      if (METHODS.includes(method)) documented.add(`${method.toUpperCase()} ${normalizePath(p)}`);
    }
  }
  return documented;
}

/** Return sorted `METHOD /path` strings registered but neither documented nor excluded. */
export function findUndocumentedRoutes(registered, documented, excludes = []) {
  const excluded = new Set(excludes);
  const missing = new Set();
  for (const { method, path: p } of registered) {
    const key = `${method.toUpperCase()} ${p}`;
    if (!documented.has(key) && !excluded.has(key)) missing.add(key);
  }
  return [...missing].sort();
}

/** Load the merged OpenAPI spec built from api/docs/paths/*.js. */
export function loadDocumentedSpec(root = backendRoot) {
  return swaggerJsdoc({
    definition: { openapi: '3.0.0', info: { title: 'coverage', version: '0' } },
    apis: [path.join(root, 'api', 'docs', 'paths', '*.js')],
  });
}

const GOVERNANCE_IDENTIFIERS = ['policy', 'approval', 'dispute', 'audit'];

const hasParam = (op, location, name) =>
  Array.isArray(op?.parameters) &&
  op.parameters.some((p) => p && p.in === location && p.name === name);

const hasHeaderParam = (op, name) => hasParam(op, 'header', name);

const hasResponse = (op, status) => Boolean(op?.responses && op.responses[String(status)]);

const responseReferencesEnvelope = (op, status) => {
  const response = op?.responses?.[String(status)];
  if (!response) return false;
  const serialized = JSON.stringify(response);
  return /error/i.test(serialized) && /envelope|standard/i.test(serialized);
};

const mentionsGovernanceIdentifiers = (node) => {
  const serialized = JSON.stringify(node || {});
  return GOVERNANCE_IDENTIFIERS.every((id) => serialized.toLowerCase().includes(id));
};

/**
 * Contract regression checks for the Trustchain governance documentation.
 *
 * Each check asserts that a documented contract element is still present so
 * that removing pagination bounds, structured metrics, idempotency handling or
 * the standard error envelope fails the coverage run instead of silently
 * regressing the published API contract.
 */
export function checkGovernanceContracts(spec = loadDocumentedSpec()) {
  const failures = [];
  const paths = spec.paths || {};
  const fail = (message) => failures.push(message);

  // #862 KYC: pagination parameters with explicit upper bounds.
  const kycPath = paths['/api/kyc'] || paths['/kyc'];
  const kycGet = kycPath?.get;
  if (!kycGet) {
    fail('KYC: GET /api/kyc operation is missing from the OpenAPI contract');
  } else {
    for (const name of ['page', 'limit']) {
      if (!hasParam(kycGet, 'query', name)) {
        fail(`KYC: query parameter "${name}" is missing from GET /api/kyc`);
      }
    }
    const limit = (kycGet.parameters || []).find((p) => p?.in === 'query' && p?.name === 'limit');
    if (limit && !(limit.schema && typeof limit.schema.maximum === 'number')) {
      fail('KYC: query parameter "limit" must declare a numeric maximum upper bound');
    }
    if (!mentionsGovernanceIdentifiers(kycGet)) {
      fail('KYC: governance identifiers (policy, approval, dispute, audit) are missing from GET /api/kyc');
    }
  }

  // #863 Notifications: structured metrics fields and headers.
  const notificationsPath = paths['/api/notifications'] || paths['/notifications'];
  const notificationsGet = notificationsPath?.get;
  if (!notificationsGet) {
    fail('Notifications: GET /api/notifications operation is missing from the OpenAPI contract');
  } else {
    const serialized = JSON.stringify(notificationsGet);
    for (const field of ['metrics', 'policyId', 'approvalId', 'disputeId', 'auditId']) {
      if (!serialized.includes(field)) {
        fail(`Notifications: structured metrics field "${field}" is missing from GET /api/notifications`);
      }
    }
    if (!hasHeaderParam(notificationsGet, 'X-Request-Id') && !hasHeaderParam(notificationsGet, 'X-Correlation-Id')) {
      fail('Notifications: correlation/request header parameter is missing from GET /api/notifications');
    }
    if (!mentionsGovernanceIdentifiers(notificationsGet)) {
      fail('Notifications: governance identifiers (policy, approval, dispute, audit) are missing from GET /api/notifications');
    }
  }

  // #868 Search: Idempotency-Key header plus replay and conflict responses.
  const searchPath = paths['/api/search'] || paths['/search'];
  const searchGet = searchPath?.get;
  if (!searchGet) {
    fail('Search: GET /api/search operation is missing from the OpenAPI contract');
  } else {
    if (!hasHeaderParam(searchGet, 'Idempotency-Key')) {
      fail('Search: "Idempotency-Key" header parameter is missing from GET /api/search');
    }
    if (!hasResponse(searchGet, 409)) {
      fail('Search: 409 conflict response is missing from GET /api/search');
    }
    const serialized = JSON.stringify(searchGet);
    if (!/replay/i.test(serialized)) {
      fail('Search: idempotent replay response is missing from GET /api/search');
    }
    if (!mentionsGovernanceIdentifiers(searchGet)) {
      fail('Search: governance identifiers (policy, approval, dispute, audit) are missing from GET /api/search');
    }
  }

  // #869 Users: standard error envelope on error responses.
  const usersPath = paths['/api/users'] || paths['/users'];
  const usersGet = usersPath?.get;
  if (!usersGet) {
    fail('Users: GET /api/users operation is missing from the OpenAPI contract');
  } else {
    const errorStatuses = ['400', '401', '403', '404', '409', '500'];
    const documentedErrors = errorStatuses.filter((status) => hasResponse(usersGet, status));
    if (documentedErrors.length === 0) {
      fail('Users: no error responses are documented for GET /api/users');
    }
    for (const status of documentedErrors) {
      if (!responseReferencesEnvelope(usersGet, status)) {
        fail(`Users: response ${status} for GET /api/users does not reference the standard error envelope`);
      }
    }
    if (!mentionsGovernanceIdentifiers(usersGet)) {
      fail('Users: governance identifiers (policy, approval, dispute, audit) are missing from GET /api/users');
    }
  }

  return failures;
}

/** Run the governance contract checks and throw when any contract element regressed. */
export function assertGovernanceContracts(spec = loadDocumentedSpec()) {
  const failures = checkGovernanceContracts(spec);
  if (failures.length > 0) {
    throw new Error(`OpenAPI governance contract regression:\n- ${failures.join('\n- ')}`);
  }
  return true;
}
