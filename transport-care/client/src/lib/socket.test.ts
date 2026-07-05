import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * Fake Socket.IO client. `io()` returns this so the socket lib can be unit
 * tested without opening a real WebSocket (which jsdom cannot do). Defined via
 * vi.hoisted so it is available inside the hoisted vi.mock factory below.
 */
const { fakeSocket, ioMock } = vi.hoisted(() => {
  const socket = {
    connected: true,
    disconnect: vi.fn(),
  };
  return { fakeSocket: socket, ioMock: vi.fn(() => socket) };
});

vi.mock('socket.io-client', () => ({
  io: ioMock,
}));

import { connectSocket, disconnectSocket, getSocket } from './socket';
import { storeSession } from './auth';

/**
 * Unit-level coverage of the client socket wiring behind notif-001:
 *  - connect uses the stored access token as `auth: { token }` and enables
 *    automatic reconnection (verification step 6);
 *  - a second connect reuses the one connection (singleton);
 *  - disconnect closes the socket on logout (verification step 4);
 *  - no token → no connection attempt.
 */
describe('client socket lib', () => {
  beforeEach(() => {
    localStorage.clear();
    ioMock.mockClear();
    fakeSocket.disconnect.mockClear();
    // Ensure a clean singleton between tests.
    disconnectSocket();
    ioMock.mockClear();
  });

  afterEach(() => {
    disconnectSocket();
  });

  function seedSession(accessToken: string): void {
    storeSession({
      accessToken,
      refreshToken: 'refresh',
      user: { id: 'u1', name: 'Ann', role: 'driver', facilityId: 'f1' },
    });
  }

  it('connects with the stored access token and reconnection enabled', () => {
    seedSession('access-123');

    const socket = connectSocket();

    expect(socket).toBe(fakeSocket);
    expect(ioMock).toHaveBeenCalledTimes(1);
    const options = (ioMock.mock.calls[0] as unknown[])[0] as {
      auth: { token: string };
      reconnection: boolean;
    };
    expect(options.auth).toEqual({ token: 'access-123' });
    expect(options.reconnection).toBe(true);
    expect(getSocket()).toBe(fakeSocket);
  });

  it('reuses the existing connection on a second connect', () => {
    seedSession('access-123');

    connectSocket();
    connectSocket();

    expect(ioMock).toHaveBeenCalledTimes(1);
  });

  it('does not connect when there is no access token', () => {
    const socket = connectSocket();

    expect(socket).toBeNull();
    expect(ioMock).not.toHaveBeenCalled();
    expect(getSocket()).toBeNull();
  });

  it('disconnects and clears the singleton on logout', () => {
    seedSession('access-123');
    connectSocket();

    disconnectSocket();

    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
    expect(getSocket()).toBeNull();
  });
});
