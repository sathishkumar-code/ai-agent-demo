import type { Server as HttpServer } from 'http';
import { Server, type Socket } from 'socket.io';
import { verifyAccessToken, type TokenPayload } from '../utils/jwt';

/**
 * Per-connection data attached by the auth middleware. Once a socket clears the
 * `io.use` guard its verified JWT claims live on `socket.data.user`, so the
 * connection handler (and any future feature) can read the authenticated
 * user's id/role/facility without re-parsing the token.
 */
export interface SocketData {
  user: TokenPayload;
}

/** The Socket.IO server type specialised with our per-socket data shape. */
export type AppSocketServer = Server<
  Record<string, never>,
  Record<string, never>,
  Record<string, never>,
  SocketData
>;

/** The room a single user's own devices join — used for personal notifications. */
export function userRoom(userId: string): string {
  return `user:${userId}`;
}

/** The room every user in a facility joins — used for facility-wide broadcasts. */
export function facilityRoom(facilityId: string): string {
  return `facility:${facilityId}`;
}

/**
 * Reads the access token off a handshake. The browser client sends it via
 * `auth: { token }` (→ `handshake.auth.token`); command-line probes such as
 * `wscat -c 'ws://host/socket.io/?token=...'` send it as a query param
 * (→ `handshake.query.token`). Both are supported so either path can connect.
 */
function extractToken(socket: Socket): string | null {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.length > 0) {
    return authToken;
  }
  const queryToken = socket.handshake.query?.token;
  if (typeof queryToken === 'string' && queryToken.length > 0) {
    return queryToken;
  }
  return null;
}

/**
 * Attaches a Socket.IO server to the shared Express HTTP server.
 *
 * Auth is enforced in an `io.use` middleware that mirrors the REST auth
 * middleware: it verifies the JWT and rejects any socket whose token is
 * missing, malformed, expired, or signed with the wrong key — the client sees a
 * `connect_error` and never reaches the connection handler. On success the
 * connection handler joins the socket to its personal room (`user:<userId>`)
 * and, for facility-scoped users, its facility room (`facility:<facilityId>`),
 * so later features can target a single user or a whole facility. The global
 * super_admin has no facility and joins only its personal room.
 */
export function createSocketServer(httpServer: HttpServer): AppSocketServer {
  const io: AppSocketServer = new Server(httpServer, {
    // The client connects same-origin in production and via the Vite dev proxy
    // in development; allow both by reflecting the request origin.
    cors: { origin: true, credentials: true },
  });

  io.use((socket, next) => {
    const token = extractToken(socket);
    if (!token) {
      next(new Error('Authentication required'));
      return;
    }

    try {
      socket.data.user = verifyAccessToken(token);
      next();
    } catch {
      next(new Error('Authentication required'));
    }
  });

  io.on('connection', (socket) => {
    const { userId, facilityId } = socket.data.user;
    void socket.join(userRoom(userId));
    if (facilityId) {
      void socket.join(facilityRoom(facilityId));
    }
  });

  return io;
}
