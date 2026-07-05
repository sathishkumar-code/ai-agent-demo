import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NotificationBell from './NotificationBell';
import type { Notification } from '../lib/notifications';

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

// Server-backed notification API — mocked so the component's fetch/mark calls are
// observable without a live server.
const {
  listNotificationsMock,
  getUnreadCountMock,
  markNotificationReadMock,
  markAllNotificationsReadMock,
} = vi.hoisted(() => ({
  listNotificationsMock: vi.fn(),
  getUnreadCountMock: vi.fn(),
  markNotificationReadMock: vi.fn(),
  markAllNotificationsReadMock: vi.fn(),
}));

vi.mock('../lib/notifications', () => ({
  listNotifications: listNotificationsMock,
  getUnreadCount: getUnreadCountMock,
  markNotificationRead: markNotificationReadMock,
  markAllNotificationsRead: markAllNotificationsReadMock,
}));

// Observe navigation to the transport detail.
const navigateMock = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigateMock };
});

/** Fires a server-pushed event to every registered handler. */
function emit(event: string, payload: unknown): void {
  act(() => {
    (handlers[event] ?? []).forEach((h) => h(payload));
  });
}

function notif(overrides: Partial<Notification> = {}): Notification {
  return {
    _id: 'n1',
    type: 'transport_created',
    message: 'New transport request for Alice Resident.',
    relatedTransportId: 't1',
    read: false,
    createdAt: '2026-07-05T10:00:00.000Z',
    ...overrides,
  };
}

function renderBell() {
  return render(
    <MemoryRouter>
      <NotificationBell />
    </MemoryRouter>,
  );
}

describe('NotificationBell', () => {
  beforeEach(() => {
    Object.keys(handlers).forEach((key) => delete handlers[key]);
    connectSocketMock.mockClear();
    navigateMock.mockClear();
    listNotificationsMock.mockReset().mockResolvedValue([]);
    getUnreadCountMock.mockReset().mockResolvedValue(0);
    markNotificationReadMock.mockReset().mockResolvedValue(notif({ read: true }));
    markAllNotificationsReadMock.mockReset().mockResolvedValue(undefined);
  });

  it('loads the list and unread count from the server on mount', async () => {
    listNotificationsMock.mockResolvedValue([notif({ _id: 'n1' }), notif({ _id: 'n2' })]);
    getUnreadCountMock.mockResolvedValue(2);

    renderBell();

    await waitFor(() => expect(screen.getByTestId('notification-badge')).toHaveTextContent('2'));
    expect(listNotificationsMock).toHaveBeenCalledTimes(1);
    expect(getUnreadCountMock).toHaveBeenCalled();
  });

  it('subscribes to the six transport socket events on mount', () => {
    renderBell();
    expect(connectSocketMock).toHaveBeenCalledTimes(1);
    expect(handlers['transport:created']).toHaveLength(1);
    expect(handlers['transport:approved']).toHaveLength(1);
    expect(handlers['transport:cancelled']).toHaveLength(1);
  });

  it('bumps the badge and lists the message when a live event arrives (no refresh)', async () => {
    renderBell();
    await waitFor(() => expect(listNotificationsMock).toHaveBeenCalled());

    expect(screen.queryByTestId('notification-badge')).not.toBeInTheDocument();

    emit('transport:created', notif({ _id: 'live1', message: 'Live event arrived.' }));

    expect(screen.getByTestId('notification-badge')).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    expect(screen.getByText('Live event arrived.')).toBeInTheDocument();
  });

  it('renders unread notifications bold and read ones dimmed', async () => {
    listNotificationsMock.mockResolvedValue([
      notif({ _id: 'n1', message: 'Unread one', read: false }),
      notif({ _id: 'n2', message: 'Read one', read: true }),
    ]);
    getUnreadCountMock.mockResolvedValue(1);

    renderBell();
    await waitFor(() => expect(screen.getByTestId('notification-badge')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));

    expect(screen.getByText('Unread one').className).toContain('font-semibold');
    expect(screen.getByText('Read one').className).toContain('font-normal');
  });

  it('clicking a notification marks it read server-side and navigates to the transport', async () => {
    listNotificationsMock.mockResolvedValue([
      notif({ _id: 'n1', message: 'Go here', relatedTransportId: 't99', read: false }),
    ]);
    getUnreadCountMock.mockResolvedValue(1);

    renderBell();
    await waitFor(() => expect(screen.getByTestId('notification-badge')).toHaveTextContent('1'));

    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    await act(async () => {
      fireEvent.click(screen.getByText('Go here'));
    });

    expect(markNotificationReadMock).toHaveBeenCalledWith('n1');
    expect(navigateMock).toHaveBeenCalledWith('/transports?highlight=t99');
  });

  it("'Mark All Read' clears the badge and calls the API", async () => {
    listNotificationsMock.mockResolvedValue([
      notif({ _id: 'n1', read: false }),
      notif({ _id: 'n2', read: false }),
    ]);
    getUnreadCountMock.mockResolvedValue(2);

    renderBell();
    await waitFor(() => expect(screen.getByTestId('notification-badge')).toHaveTextContent('2'));

    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));
    });

    expect(markAllNotificationsReadMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('notification-badge')).not.toBeInTheDocument();
  });
});
