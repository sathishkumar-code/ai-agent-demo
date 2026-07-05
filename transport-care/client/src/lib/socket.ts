import { io, type Socket } from 'socket.io-client';
import { getAccessToken } from './auth';

/**
 * The single app-wide Socket.IO connection. Held in a module-level singleton so
 * every part of the UI shares one connection rather than opening its own.
 */
let socket: Socket | null = null;

/**
 * Opens the real-time connection after login. Connects same-origin (the Vite
 * dev proxy forwards `/socket.io` to the API server in development; in
 * production the API serves the app), authenticating with the current access
 * token via `auth: { token }` — the server validates it in its `io.use` guard
 * and rejects invalid tokens.
 *
 * Reconnection is left on (socket.io-client's default), so a dropped connection
 * — e.g. the browser going offline — is retried automatically until the network
 * returns. Calling this when already connected is a no-op, so it is safe to run
 * on every login and on app start for a persisted session.
 */
export function connectSocket(): Socket | null {
  const token = getAccessToken();
  if (!token) {
    return null;
  }
  if (socket) {
    return socket;
  }
  socket = io({
    auth: { token },
    // Explicit for clarity — these are the socket.io-client defaults that give
    // us automatic reconnection with backoff after a network drop.
    reconnection: true,
    reconnectionAttempts: Infinity,
  });
  return socket;
}

/**
 * Closes the real-time connection on logout so a stale socket is not left open
 * once the session ends. Safe to call when already disconnected.
 */
export function disconnectSocket(): void {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
}

/** The current socket, or null when logged out. */
export function getSocket(): Socket | null {
  return socket;
}
