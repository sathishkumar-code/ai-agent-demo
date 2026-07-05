import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { connectSocket } from '../lib/socket';
import {
  getUnreadCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type Notification,
} from '../lib/notifications';

/**
 * The Socket.IO events a transport mutation raises (notif-002). The bell listens
 * for all six so any transport change the current user is a party to surfaces in
 * real time — the server has already persisted a matching notification, so the
 * push simply keeps the open bell current without a refetch.
 */
const TRANSPORT_EVENTS = [
  'transport:created',
  'transport:approved',
  'transport:rejected',
  'transport:assigned',
  'transport:status_changed',
  'transport:cancelled',
] as const;

/** How many notifications the dropdown loads (first page, newest first). */
const PAGE_SIZE = 20;

/**
 * A header bell showing the signed-in user's persisted notifications (notif-003).
 *
 * On mount it loads the notification list and unread count from the server. It
 * also subscribes to the shared app socket so a live transport event prepends to
 * the list and bumps the badge without a refetch. Opening the dropdown lists the
 * notifications (unread bold, read dimmed). Clicking a notification marks it read
 * server-side and navigates to the related transport. 'Mark All Read' clears the
 * badge in one call.
 */
export default function NotificationBell() {
  const navigate = useNavigate();
  const [items, setItems] = useState<Notification[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);

  const refreshUnread = useCallback(async () => {
    try {
      setUnread(await getUnreadCount());
    } catch {
      // A transient failure just leaves the last-known count in place.
    }
  }, []);

  const loadList = useCallback(async () => {
    try {
      setItems(await listNotifications(1, PAGE_SIZE));
    } catch {
      // Leave any previously loaded items in place on a transient failure.
    }
  }, []);

  // Initial load: list + unread count.
  useEffect(() => {
    void loadList();
    void refreshUnread();
  }, [loadList, refreshUnread]);

  // Keep the latest handler in a ref so the socket effect attaches a single
  // stable listener without re-subscribing on every state change.
  const handlerRef = useRef<(payload: Notification) => void>(() => {});
  handlerRef.current = (payload: Notification) => {
    setItems((prev) => {
      // Guard against a duplicate if the same notification is also refetched.
      if (payload._id && prev.some((n) => n._id === payload._id)) {
        return prev;
      }
      return [{ ...payload, read: false }, ...prev];
    });
    setUnread((count) => count + 1);
  };

  useEffect(() => {
    const socket = connectSocket();
    if (!socket) {
      return;
    }
    const listener = (payload: Notification): void => handlerRef.current(payload);
    TRANSPORT_EVENTS.forEach((event) => socket.on(event, listener));
    return () => {
      TRANSPORT_EVENTS.forEach((event) => socket.off(event, listener));
    };
  }, []);

  function toggleOpen(): void {
    setOpen((wasOpen) => !wasOpen);
  }

  async function handleClick(notification: Notification): Promise<void> {
    setOpen(false);
    if (!notification.read) {
      // Optimistically reflect the read state, then persist it.
      setItems((prev) =>
        prev.map((n) => (n._id === notification._id ? { ...n, read: true } : n)),
      );
      setUnread((count) => Math.max(0, count - 1));
      try {
        await markNotificationRead(notification._id);
      } catch {
        // Re-sync on failure so the badge stays accurate.
        void refreshUnread();
      }
    }
    if (notification.relatedTransportId) {
      navigate(`/transports?highlight=${notification.relatedTransportId}`);
    }
  }

  async function handleMarkAllRead(): Promise<void> {
    setItems((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnread(0);
    try {
      await markAllNotificationsRead();
    } catch {
      void refreshUnread();
    }
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={toggleOpen}
        aria-label={`Notifications${unread > 0 ? ` (${unread} unread)` : ''}`}
        className="relative rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
      >
        <span aria-hidden="true">🔔</span>
        <span className="ml-1">Notifications</span>
        {unread > 0 && (
          <span
            data-testid="notification-badge"
            className="absolute -right-2 -top-2 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-semibold text-white"
          >
            {unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-10 mt-2 w-80 rounded-md border border-slate-200 bg-white shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2">
            <span className="text-sm font-semibold text-slate-700">Notifications</span>
            <button
              type="button"
              onClick={handleMarkAllRead}
              disabled={unread === 0}
              className="text-xs font-medium text-blue-600 hover:text-blue-500 disabled:text-slate-300"
            >
              Mark All Read
            </button>
          </div>
          <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
            {items.length === 0 ? (
              <li className="px-4 py-3 text-sm text-slate-500">No notifications yet.</li>
            ) : (
              items.map((n) => (
                <li key={n._id}>
                  <button
                    type="button"
                    onClick={() => handleClick(n)}
                    className={`block w-full px-4 py-3 text-left text-sm hover:bg-slate-50 ${
                      n.read ? 'font-normal text-slate-400' : 'font-semibold text-slate-800'
                    }`}
                  >
                    {n.message}
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
