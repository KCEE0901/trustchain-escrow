/**
 * chatSocket.js — Dynamic authenticated dispute chat namespaces
 *
 * Creates per-dispute Socket.IO namespaces at /dispute/:id.
 * Before a client joins, the handshake middleware:
 *   1. Verifies the JWT from the Authorization header or `token` query param
 *   2. Confirms the wallet address is a party to the dispute
 *      (client, freelancer, or arbitrator on the parent escrow)
 *
 * Usage:
 *   import { attachChatSocket } from './api/sockets/chatSocket.js';
 *   attachChatSocket(io);
 */

import jwt from 'jsonwebtoken';
import prisma from '../../lib/prisma.js';
import { createModuleLogger } from '../../config/logger.js';
import { JWT_SECRET, JWT_ALGORITHM } from '../../config/secrets.js';

const log = createModuleLogger('chatSocket');

const DISPUTE_NS_RE = /^\/dispute\/(\d+)$/;

// ── Bounds (#935) ─────────────────────────────────────────────────────────────

/** Dispute ids are 32-bit integers in the database. */
const MAX_DISPUTE_ID = 2_147_483_647;
/** Upper bound for each address list in an access-change notification. */
const MAX_ACCESS_CHANGE_ADDRESSES = 100;
/** Sockets are processed in pages of this size when notifying a room. */
const SOCKET_PAGE_SIZE = 100;
const MAX_MESSAGE_LENGTH = 4000;
const MAX_TOKEN_LENGTH = 4096;

/** Parse a dispute id from a namespace name; null when absent or out of range. */
function parseDisputeId(nspName) {
  const match = String(nspName).match(DISPUTE_NS_RE);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id >= 1 && id <= MAX_DISPUTE_ID ? id : null;
}

/**
 * Iterate sockets in pages of `SOCKET_PAGE_SIZE`, yielding to the event loop between
 * pages so a very large room cannot block other work while it is notified.
 */
async function* pageOfSockets(sockets) {
  for (let offset = 0; offset < sockets.length; offset += SOCKET_PAGE_SIZE) {
    for (const sock of sockets.slice(offset, offset + SOCKET_PAGE_SIZE)) yield sock;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Cap an address list at `MAX_ACCESS_CHANGE_ADDRESSES` unique string entries. */
function boundAddresses(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((a) => typeof a === 'string' && a))].slice(
    0,
    MAX_ACCESS_CHANGE_ADDRESSES,
  );
}

// ── Request validation (#936) ─────────────────────────────────────────────────

/**
 * Validate a `message:send` payload. Returns a failure reason, or null when valid.
 * @param {unknown} data
 */
function validateMessagePayload(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'payload_not_object';
  if (typeof data.content !== 'string') return 'content_not_string';
  if (!data.content.trim()) return 'content_empty';
  return null;
}

/** Failure telemetry for rejected or failed socket events. */
function reportSocketFailure(event, socket, reason, extra = {}) {
  log.warn({
    msg: 'chat_socket_failure',
    event,
    reason,
    socketId: socket?.id,
    disputeId: socket?.data?.disputeId ?? null,
    address: socket?.data?.address ?? null,
    ...extra,
  });
}

// ── JWT extraction ────────────────────────────────────────────────────────────

function extractToken(socket) {
  // Prefer Authorization header, fall back to query param
  const auth = socket.handshake.headers?.authorization;
  const token =
    auth?.startsWith('Bearer ')
      ? auth.slice(7)
      : (socket.handshake.auth?.token ?? socket.handshake.query?.token ?? null);
  // Only a bounded string can be a token (the query may carry arrays or objects).
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    if (token != null) {
      reportSocketFailure('handshake', socket, 'token_malformed', { receivedType: typeof token });
    }
    return null;
  }
  return token;
}

function verifyJwt(token) {
  try {
    const payload = jwt.verify(token, JWT_SECRET, { algorithms: [JWT_ALGORITHM] });
    return payload;
  } catch {
    return null;
  }
}

// ── Dispute membership check ──────────────────────────────────────────────────

/**
 * Returns true if `address` is the client, freelancer, or arbitrator
 * on the escrow linked to `disputeId`.
 */
async function isDisputeParty(disputeId, address) {
  if (!address || typeof address !== 'string') return false;

  const dispute = await prisma.dispute.findUnique({
    where: { id: Number(disputeId) },
    select: {
      escrow: {
        select: {
          clientAddress: true,
          freelancerAddress: true,
          arbiterAddress: true,
        },
      },
    },
  });

  if (!dispute?.escrow) return false;

  const { clientAddress, freelancerAddress, arbiterAddress } = dispute.escrow;
  const a = address.trim();
  return a === clientAddress || a === freelancerAddress || a === arbiterAddress;
}

// ── Namespace factory ─────────────────────────────────────────────────────────

/**
 * Creates (or reuses) a Socket.IO namespace for a specific dispute.
 * The namespace is /dispute/:id and uses a room named `dispute:<id>`.
 */
function getOrCreateDisputeNamespace(io, disputeId) {
  const nsp = `/dispute/${disputeId}`;

  // Socket.IO caches namespaces — return existing one if already set up
  if (io._nsps?.has(nsp)) return io.of(nsp);

  const namespace = io.of(nsp);

  // ── Handshake auth middleware ─────────────────────────────────────────────
  namespace.use(async (socket, next) => {
    const token = extractToken(socket);
    if (!token) {
      log.warn({ msg: 'chat_auth_missing', nsp, socketId: socket.id });
      return next(new Error('Authentication required'));
    }

    const payload = verifyJwt(token);
    if (!payload) {
      log.warn({ msg: 'chat_auth_invalid_jwt', nsp, socketId: socket.id });
      return next(new Error('Invalid or expired token'));
    }

    const address = payload.address;
    let allowed = false;
    try {
      allowed = await isDisputeParty(disputeId, address);
    } catch (err) {
      log.error({ msg: 'chat_auth_db_error', nsp, err: err.message });
      return next(new Error('Authorization check failed'));
    }

    if (!allowed) {
      log.warn({ msg: 'chat_auth_denied', nsp, address, socketId: socket.id });
      return next(new Error('Not authorized for this dispute'));
    }

    // Attach verified identity to socket
    socket.data.address = address;
    socket.data.userId = payload.userId ?? payload.sub ?? null;
    socket.data.disputeId = disputeId;

    log.info({ msg: 'chat_auth_ok', nsp, address, socketId: socket.id });
    next();
  });

  // ── Connection handler ────────────────────────────────────────────────────
  namespace.on('connection', (socket) => {
    const room = `dispute:${disputeId}`;
    socket.join(room);

    log.info({
      msg: 'chat_connected',
      nsp,
      room,
      address: socket.data.address,
      socketId: socket.id,
    });

    // Notify room of new participant
    socket.to(room).emit('user:joined', {
      address: socket.data.address,
      timestamp: new Date().toISOString(),
    });

    // ── Incoming message ────────────────────────────────────────────────────
    socket.on('message:send', (data, ack) => {
      const invalid = validateMessagePayload(data);
      if (invalid) {
        reportSocketFailure('message:send', socket, invalid);
        if (typeof ack === 'function') ack({ error: 'Empty message' });
        return;
      }

      const message = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        disputeId,
        content: data.content.trim().slice(0, MAX_MESSAGE_LENGTH), // cap at 4 KB
        sender: socket.data.address,
        timestamp: new Date().toISOString(),
      };

      // Broadcast to all sockets in the room (including sender)
      namespace.to(room).emit('message:new', message);

      log.info({ msg: 'chat_message', nsp, room, sender: socket.data.address });

      if (typeof ack === 'function') ack({ ok: true, id: message.id });
    });

    // ── Typing indicator ────────────────────────────────────────────────────
    socket.on('typing:start', () => {
      socket.to(room).emit('typing:start', { address: socket.data.address });
    });

    socket.on('typing:stop', () => {
      socket.to(room).emit('typing:stop', { address: socket.data.address });
    });

    // ── Disconnect ──────────────────────────────────────────────────────────
    socket.on('disconnect', (reason) => {
      log.info({
        msg: 'chat_disconnected',
        nsp,
        address: socket.data.address,
        reason,
        socketId: socket.id,
      });
      socket.to(room).emit('user:left', {
        address: socket.data.address,
        timestamp: new Date().toISOString(),
      });
    });
  });

  return namespace;
}

// ── Dynamic namespace routing ─────────────────────────────────────────────────

/**
 * Attaches a dynamic namespace handler to the Socket.IO server.
 * Any connection to /dispute/:id is intercepted here.
 *
 * @param {import('socket.io').Server} io
 */
export function attachChatSocket(io) {
  // Socket.IO supports regex-based dynamic namespaces
  io.of(DISPUTE_NS_RE).on('connection', async (socket) => {
    // Extract disputeId from the namespace name
    const disputeId = parseDisputeId(socket.nsp.name);
    if (disputeId === null) {
      reportSocketFailure('connection', socket, 'invalid_dispute_id', { nsp: socket.nsp.name });
      socket.disconnect(true);
      return;
    }

    // Re-run auth inline (dynamic namespace middleware runs before this)
    // but we still need to set up the room and event handlers.
    const room = `dispute:${disputeId}`;
    socket.join(room);

    socket.to(room).emit('user:joined', {
      address: socket.data.address,
      timestamp: new Date().toISOString(),
    });

    socket.on('error', (err) => {
      reportSocketFailure('socket', socket, 'socket_error', { err: err?.message });
    });

    socket.on('message:send', (data, ack) => {
      const invalid = validateMessagePayload(data);
      if (invalid) {
        reportSocketFailure('message:send', socket, invalid);
        if (typeof ack === 'function') ack({ error: 'Empty message' });
        return;
      }
      const message = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        disputeId,
        content: data.content.trim().slice(0, MAX_MESSAGE_LENGTH),
        sender: socket.data.address,
        timestamp: new Date().toISOString(),
      };
      socket.nsp.to(room).emit('message:new', message);
      if (typeof ack === 'function') ack({ ok: true, id: message.id });
    });

    socket.on('typing:start', () => {
      socket.to(room).emit('typing:start', { address: socket.data.address });
    });

    socket.on('typing:stop', () => {
      socket.to(room).emit('typing:stop', { address: socket.data.address });
    });

    socket.on('disconnect', () => {
      socket.to(room).emit('user:left', {
        address: socket.data.address,
        timestamp: new Date().toISOString(),
      });
    });
  });

  // Apply auth middleware to the dynamic namespace pattern
  io.of(DISPUTE_NS_RE).use(async (socket, next) => {
    const disputeId = parseDisputeId(socket.nsp.name);
    if (disputeId === null) {
      reportSocketFailure('handshake', socket, 'invalid_dispute_id', { nsp: socket.nsp.name });
      return next(new Error('Invalid namespace'));
    }

    const token = extractToken(socket);
    if (!token) return next(new Error('Authentication required'));

    const payload = verifyJwt(token);
    if (!payload) return next(new Error('Invalid or expired token'));

    const address = payload.address;
    let allowed = false;
    try {
      allowed = await isDisputeParty(disputeId, address);
    } catch (err) {
      log.error({ msg: 'chat_auth_db_error', err: err.message });
      return next(new Error('Authorization check failed'));
    }

    if (!allowed) {
      log.warn({ msg: 'chat_auth_denied', disputeId, address });
      return next(new Error('Not authorized for this dispute'));
    }

    socket.data.address = address;
    socket.data.userId = payload.userId ?? payload.sub ?? null;
    socket.data.disputeId = disputeId;
    next();
  });

  log.info({ msg: 'chat_socket_attached', pattern: DISPUTE_NS_RE.toString() });
}

// ── Access-change broadcasting ────────────────────────────────────────────────

/**
 * Notify connected sockets in a dispute room about party changes.
 *
 * Call this whenever the escrow linked to a dispute has its client /
 * freelancer / arbiterAddress updated so that chat participants learn
 * about their new (or removed) access without polling.
 *
 * @param {import('socket.io').Server} io
 * @param {number|string} disputeId
 * @param {object} changes
 * @param {string[]} [changes.added]    Wallet addresses that have been granted access
 * @param {string[]} [changes.removed]  Wallet addresses whose access has been revoked
 * @param {string[]} [changes.changed]  Wallet addresses whose role has changed
 * @param {object}  [changes.roles]     Map of address → new role label (optional)
 */
async function broadcastAccessChange(io, disputeId, changes = {}) {
  const parsedId = Number(disputeId);
  if (!Number.isSafeInteger(parsedId) || parsedId < 1 || parsedId > MAX_DISPUTE_ID) {
    log.warn({ msg: 'chat_access_change_rejected', reason: 'invalid_dispute_id' });
    return;
  }
  const { roles = {} } = changes;
  const added = boundAddresses(changes.added);
  const removed = boundAddresses(changes.removed);
  const changed = boundAddresses(changes.changed);
  if (
    [changes.added, changes.removed, changes.changed].some(
      (list) => Array.isArray(list) && list.length > MAX_ACCESS_CHANGE_ADDRESSES,
    )
  ) {
    log.warn({ msg: 'chat_access_change_truncated', disputeId: parsedId, max: MAX_ACCESS_CHANGE_ADDRESSES });
  }

  const nsp = `/dispute/${disputeId}`;
  const room = `dispute:${disputeId}`;
  const timestamp = new Date().toISOString();

  // Retrieve the namespace if it exists; if the room was never opened there
  // is nothing to notify.
  if (!io._nsps?.has(nsp)) return;

  const namespace = io.of(nsp);

  // ── Notify addresses that have lost access ─────────────────────────────
  if (removed.length > 0) {
    // Find connected sockets for each removed address and disconnect them
    const sockets = await namespace.in(room).fetchSockets();
    for await (const sock of pageOfSockets(sockets)) {
      if (removed.includes(sock.data.address)) {
        sock.emit('access:revoked', {
          address: sock.data.address,
          disputeId: Number(disputeId),
          reason: 'Your access to this dispute chat has been revoked.',
          timestamp,
        });
        // Disconnect after a brief moment so the client can receive the event
        setTimeout(() => sock.disconnect(true), 200);
        log.info({ msg: 'chat_access_revoked', nsp, address: sock.data.address });
      }
    }
  }

  // ── Notify addresses whose role has changed ────────────────────────────
  if (changed.length > 0) {
    const sockets = await namespace.in(room).fetchSockets();
    for await (const sock of pageOfSockets(sockets)) {
      if (changed.includes(sock.data.address)) {
        sock.emit('access:changed', {
          address: sock.data.address,
          disputeId: Number(disputeId),
          newRole: roles[sock.data.address] ?? null,
          timestamp,
        });
        log.info({ msg: 'chat_access_changed', nsp, address: sock.data.address });
      }
    }
  }

  // ── Notify newly-added addresses (broadcast to room) ──────────────────
  if (added.length > 0) {
    namespace.to(room).emit('access:changed', {
      address: null,
      disputeId: Number(disputeId),
      added,
      roles,
      timestamp,
    });
    log.info({ msg: 'chat_access_added', nsp, added });
  }
}

export { getOrCreateDisputeNamespace, isDisputeParty, broadcastAccessChange };
