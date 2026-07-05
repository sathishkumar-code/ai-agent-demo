import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// The AuthProvider opens a Socket.IO connection whenever a user is signed in.
// jsdom cannot host a real WebSocket, so stub socket.io-client app-wide with an
// inert fake — no test should open a real connection. Files that need to assert
// on the socket (src/lib/socket.test.ts) declare their own vi.mock, which takes
// precedence for that file.
vi.mock('socket.io-client', () => ({
  io: vi.fn(() => ({
    connected: true,
    on: vi.fn(),
    off: vi.fn(),
    emit: vi.fn(),
    disconnect: vi.fn(),
    close: vi.fn(),
  })),
}));

// Unmount React trees after each test so DOM state does not leak between tests.
afterEach(() => {
  cleanup();
});
