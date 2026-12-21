import { listFlags, isFeatureEnabled } from '../../services/featureFlags.js';

/**
 * In-memory idempotency store for feature flag evaluation results.
 *
 * Keyed by `${userId}:${idempotencyKey}`. Each record stores the computed
 * `activeFlags` map, a fingerprint of the request payload used to detect
 * conflicting replays, the governance identifiers in effect at the time of
 * evaluation, and an expiry timestamp.
 *
 * NOTE: This store is process-local. In a multi-instance deployment the
 * idempotency guarantee is per-instance; a shared store (e.g. Redis) can be
 * swapped in behind the same accessors without changing middleware behavior.
 */
const IDEMPOTENCY_TTL_MS = 5 * 60 * 1000; // 5 minutes
const idempotencyStore = new Map();

/**
 * Extracts the governance identifiers that must remain available at each
 * boundary (policy, approval, dispute, audit) so that idempotency records and
 * structured logs can be correlated with the governance flow.
 */
function extractGovernanceContext(req) {
  const governance = req.governance || {};
  return {
    policyId: governance.policyId ?? req.policyId ?? null,
    approvalId: governance.approvalId ?? req.approvalId ?? null,
    disputeId: governance.disputeId ?? req.disputeId ?? null,
    auditId: governance.auditId ?? req.auditId ?? null,
  };
}

/**
 * Resolves the idempotency key for the request. Prefers an explicit
 * governance-scoped key, falling back to the standard `Idempotency-Key`
 * header. Returns `null` when no key is supplied (non-idempotent request).
 */
function extractIdempotencyKey(req) {
  const governanceKey = req.governance?.idempotencyKey;
  if (typeof governanceKey === 'string' && governanceKey.trim() !== '') {
    return governanceKey.trim();
  }
  const headerKey = req.headers?.['idempotency-key'];
  if (typeof headerKey === 'string' && headerKey.trim() !== '') {
    return headerKey.trim();
  }
  return null;
}

/**
 * Builds a deterministic fingerprint of the request payload so that a replay
 * with the same idempotency key but a different payload can be rejected as a
 * conflict instead of silently returning a stale result.
 */
function buildPayloadFingerprint(req) {
  const parts = [
    req.method || '',
    req.originalUrl || req.url || '',
    req.user?.id != null ? String(req.user.id) : '',
    req.user?.role != null ? String(req.user.role) : '',
  ];
  return parts.join('|');
}

function pruneExpired(now) {
  for (const [key, record] of idempotencyStore.entries()) {
    if (record.expiresAt <= now) {
      idempotencyStore.delete(key);
    }
  }
}

function getRecord(storeKey, now) {
  const record = idempotencyStore.get(storeKey);
  if (!record) return null;
  if (record.expiresAt <= now) {
    idempotencyStore.delete(storeKey);
    return null;
  }
  return record;
}

function setRecord(storeKey, record) {
  idempotencyStore.set(storeKey, record);
}

/**
 * Structured log helper. Never throws; logging failures must not affect the
 * request lifecycle.
 */
function logGovernance(event, details) {
  try {
    // eslint-disable-next-line no-console
    console.warn(JSON.stringify({ event, ...details }));
  } catch {
    // Swallow logging failures — never block the request on log output.
  }
}

/**
 * Attaches an `activeFlags` map to `req.user` so controllers can branch
 * without making individual flag lookups.
 *
 * Usage: app.use(attachFeatureFlags) — place after authMiddleware.
 *
 * req.user.activeFlags = { 'new-dashboard': true, 'beta-payments': false, ... }
 *
 * Idempotency:
 * - When a request carries an idempotency key (via `req.governance.idempotencyKey`
 *   or the `Idempotency-Key` header), the computed `activeFlags` map is stored
 *   for a short TTL keyed by user + key.
 * - A repeated request with the same key and the same payload replays the
 *   previously computed result without re-evaluating flags.
 * - A repeated request with the same key but a different payload is treated as
 *   a conflict: the stored record is left untouched, `req.idempotencyConflict`
 *   is set, and the request continues with freshly evaluated flags so no data
 *   is silently lost.
 *
 * Governance identifiers (policyId, approvalId, disputeId, auditId) are
 * preserved on `req.governanceContext` and included in idempotency records and
 * structured logs.
 *
 * Failure handling:
 * - If `listFlags` or `isFeatureEnabled` fails, the error is logged with
 *   governance identifiers and recorded on `req.featureFlagFailure` for
 *   recovery. The request is never blocked (preserving existing behavior).
 */
export async function attachFeatureFlags(req, _res, next) {
  const governanceContext = extractGovernanceContext(req);
  req.governanceContext = governanceContext;

  if (!req.user) return next();

  const now = Date.now();
  pruneExpired(now);

  const idempotencyKey = extractIdempotencyKey(req);
  const userId = req.user.id != null ? String(req.user.id) : 'anonymous';
  const storeKey = idempotencyKey ? `${userId}:${idempotencyKey}` : null;
  const fingerprint = buildPayloadFingerprint(req);

  if (storeKey) {
    const existing = getRecord(storeKey, now);
    if (existing) {
      if (existing.fingerprint === fingerprint) {
        // Idempotent replay: return the previously computed result.
        req.user.activeFlags = { ...existing.activeFlags };
        req.idempotencyReplay = true;
        logGovernance('feature_flags.idempotent_replay', {
          idempotencyKey,
          userId,
          ...governanceContext,
          ...existing.governanceContext,
        });
        return next();
      }
      // Conflict: same key, different payload. Do not corrupt stored state.
      req.idempotencyConflict = true;
      logGovernance('feature_flags.idempotency_conflict', {
        idempotencyKey,
        userId,
        ...governanceContext,
        storedGovernanceContext: existing.governanceContext,
      });
      // Fall through to fresh evaluation; stored record remains unchanged.
    }
  }

  try {
    const flags = await listFlags();
    const activeFlags = {};
    await Promise.all(
      flags.map(async (flag) => {
        activeFlags[flag.key] = await isFeatureEnabled(flag.key, req.user);
      }),
    );
    req.user.activeFlags = activeFlags;

    if (storeKey && !req.idempotencyConflict) {
      setRecord(storeKey, {
        activeFlags: { ...activeFlags },
        fingerprint,
        governanceContext,
        expiresAt: now + IDEMPOTENCY_TTL_MS,
      });
    }
  } catch (err) {
    // Never block the request on a flag evaluation failure, but never silently
    // drop the error either: record it for recovery and log structured context.
    req.featureFlagFailure = {
      message: err?.message ?? String(err),
      name: err?.name ?? 'Error',
      ...governanceContext,
      idempotencyKey: idempotencyKey ?? null,
      occurredAt: new Date(now).toISOString(),
    };
    logGovernance('feature_flags.evaluation_failed', {
      idempotencyKey: idempotencyKey ?? null,
      userId,
      error: req.featureFlagFailure.message,
      ...governanceContext,
    });
  }
  next();
}

/**
 * Test-only helper to clear the in-memory idempotency store between cases.
 */
export function __resetIdempotencyStore() {
  idempotencyStore.clear();
}