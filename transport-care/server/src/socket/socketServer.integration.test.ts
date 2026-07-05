import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server as HttpServer } from 'http';
import type { AddressInfo } from 'net';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';

// Deterministic JWT secrets so the test can mint tokens the middleware verifies.
vi.mock('../config/env', () => ({
  env: {
    jwtSecret: 'test-access-secret',
    jwtRefreshSecret: 'test-refresh-secret',
  },
}));

import { createSocketServer, userRoom, facilityRoom, type AppSocketServer } from './socketServer';
import { signAccessToken } from '../utils/jwt';

/**
 * Exercises the Socket.IO server end-to-end over a real TCP loopback, covering
 * every verification step of notif-001 (Socket.IO real-time connection):
 *
 *  1. Socket.IO is attached to the shared HTTP server.
 *  3. The connection handler validates the JWT and joins the user to
 *     `user:<userId>` and `facility:<facilityId>`.
 *  5. A connection with an invalid token is rejected with a connect_error.
 *
 * (Steps 2, 4 and 6 are browser/devtools observations of the client wiring and
 * are covered by the client socket-lib tests plus the AuthContext integration.)
 */
describe('Socket.IO server (integration)', () => {
  let httpServer: HttpServer;
  let io: AppSocketServer;
  let baseUrl: string;

  const facilityId = '650000000000000000000001';
  const driverId = '650000000000000000000010';

  beforeAll(async () => {
    httpServer = createServer();
    io = createSocketServer(httpServer);
    await new Promise<void>((resolve) => {
      httpServer.listen(0, resolve);
    });
    const { port } = httpServer.address() as AddressInfo;
    baseUrl = `http://localhost:${port}`;
  });

  afterAll(async () => {
    await io.close();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  });

  /** Opens a client socket and resolves on connect / rejects on connect_error. */
  function connect(auth: Record<string, unknown>): Promise<ClientSocket> {
    return new Promise((resolve, reject) => {
      const socket = ioClient(baseUrl, {
        auth,
        reconnection: false,
        transports: ['websocket'],
      });
      socket.on('connect', () => resolve(socket));
      socket.on('connect_error', (err) => {
        socket.close();
        reject(err);
      });
    });
  }

  it('accepts a valid token and joins the user + facility rooms', async () => {
    const token = signAccessToken({ userId: driverId, role: 'driver', facilityId });
    const socket = await connect({ token });

    expect(socket.connected).toBe(true);

    // The join happens in the server's connection handler; give the event loop a
    // tick to run it, then assert room membership from the server side.
    await new Promise((r) => setImmediate(r));
    const userMembers = await io.in(userRoom(driverId)).allSockets();
    const facilityMembers = await io.in(facilityRoom(facilityId)).allSockets();
    expect(userMembers.size).toBe(1);
    expect(facilityMembers.size).toBe(1);

    socket.close();
  });

  it('joins only the personal room for a facility-less super_admin', async () => {
    const superId = '650000000000000000000099';
    const token = signAccessToken({ userId: superId, role: 'super_admin', facilityId: null });
    const socket = await connect({ token });

    await new Promise((r) => setImmediate(r));
    const userMembers = await io.in(userRoom(superId)).allSockets();
    expect(userMembers.size).toBe(1);
    // No facility room exists for a null facilityId.
    const facilityMembers = await io.in('facility:null').allSockets();
    expect(facilityMembers.size).toBe(0);

    socket.close();
  });

  it('rejects a connection carrying an invalid token', async () => {
    await expect(connect({ token: 'invalid' })).rejects.toThrow();
  });

  it('rejects a connection with no token at all', async () => {
    await expect(connect({})).rejects.toThrow();
  });
});
