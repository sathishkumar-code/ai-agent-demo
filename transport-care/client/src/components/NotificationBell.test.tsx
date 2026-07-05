import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import NotificationBell from './NotificationBell';

/**
 * Controllable fake socket: `on`/`off` register handlers into a map, and the
 * test helper `emit` drives them synchronously — standing in for a server push
 * without a real WebSocket (jsdom cannot host one). `connectSocket` returns it.
 */
const { fakeSocket, handlers, connectSocketMock } = vi.hoisted(() => {
  const handlerMap: Record<string, ((payload: unknown) => void)[]> = {};
  const socket = {
    on(event: string, handler: (payload: unknown) => void) {
      (handlerMap[event] ??= []).push(handler);
    },
    off(event: string, handler: (payload: unknown) => void) {
      handlerMap[event] = (handlerMap[event] ?? []).filter((h) => h !== handler);
    },
  };
  return {
    fakeSocket: socket,
    handlers: handlerMap,
    connectSocketMock: vi.fn(() => socket),
  };
});

vi.mock('../lib/socket', () => ({
  connectSocket: connectSocketMock,
  getSocket: () => fakeSocket,
}));

/** Fires a server-pushed event to every registered handler. */
function emit(event: string, payload: unknown): void {
  act(() => {
    (handlers[event] ?? []).forEach((h) => h(payload));
  });
}

describe('NotificationBell', () => {
  beforeEach(() => {
    Object.keys(handlers).forEach((key) => delete handlers[key]);
    connectSocketMock.mockClear();
  });

  it('subscribes to the transport socket events on mount', () => {
    render(<NotificationBell />);
    expect(connectSocketMock).toHaveBeenCalledTimes(1);
    // A handler is registered for each of the six transport events.
    expect(handlers['transport:created']).toHaveLength(1);
    expect(handlers['transport:approved']).toHaveLength(1);
    expect(handlers['transport:cancelled']).toHaveLength(1);
  });

  it('shows an unread badge and the message when an event arrives (no refresh)', () => {
    render(<NotificationBell />);

    // No badge before any event.
    expect(screen.queryByTestId('notification-badge')).not.toBeInTheDocument();

    emit('transport:created', {
      type: 'transport_created',
      message: 'New transport request for Alice Resident.',
      read: false,
    });

    // Badge shows the unread count in real time.
    expect(screen.getByTestId('notification-badge')).toHaveTextContent('1');

    // Opening the panel reveals the message.
    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    expect(screen.getByText('New transport request for Alice Resident.')).toBeInTheDocument();
  });

  it('accumulates multiple events and clears the badge once opened', () => {
    render(<NotificationBell />);

    emit('transport:approved', {
      type: 'transport_approved',
      message: 'Your request was approved.',
      read: false,
    });
    emit('transport:assigned', {
      type: 'transport_assigned',
      message: 'You have been assigned a transport.',
      read: false,
    });

    expect(screen.getByTestId('notification-badge')).toHaveTextContent('2');

    // Opening marks everything read → badge disappears, both messages listed.
    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    expect(screen.queryByTestId('notification-badge')).not.toBeInTheDocument();
    expect(screen.getByText('Your request was approved.')).toBeInTheDocument();
    expect(screen.getByText('You have been assigned a transport.')).toBeInTheDocument();
  });
});
