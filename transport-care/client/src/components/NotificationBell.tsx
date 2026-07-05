import { useEffect, useRef, useState } from 'react';
import { connectSocket } from '../lib/socket';

/**
 * The Socket.IO events a transport mutation raises (notif-002). The bell listens
 * for all six so any transport change the current user is a party to surfaces in
 * real time — no page refresh.
 */
const TRANSPORT_EVENTS = [
  'transport:created',
  'transport:approved',
  'transport:rejected',
  'transport:assigned',
  'transport:status_changed',
  'transport:cancelled',
] as const;

/** The notification payload pushed by the server (see notificationService.ts). */
export interface TransportNotification {
  _id?: string;
  type: string;
  message: string;
  relatedTransportId?: string;
  read: boolean;
  createdAt?: string;
}

/**
 * A header bell that shows real-time transport notifications for the signed-in
 * user. It subscribes to the shared app socket on mount, prepends each incoming
 * event to an in-memory list, and shows an unread-count badge. Opening the
 * dropdown marks everything read. The list is session-local — durable history is
 * persisted server-side and left to a later feature.
 */
export default function NotificationBell() {
  const [items, setItems] = useState<TransportNotification[]>([]);
  const [open, setOpen] = useState(false);

  // Keep the latest handler in a ref so the effect can attach/detach a single
  // stable listener without re-subscribing on every state change.
  const handlerRef = useRef<(payload: TransportNotification) => void>(() => {});
  handlerRef.current = (payload: TransportNotification) => {
    setItems((prev) => [{ ...payload, read: false }, ...prev]);
  };

  useEffect(() => {
    const socket = connectSocket();
    if (!socket) {
      return;
    }
    const listener = (payload: TransportNotification): void => handlerRef.current(payload);
    TRANSPORT_EVENTS.forEach((event) => socket.on(event, listener));
    return () => {
      TRANSPORT_EVENTS.forEach((event) => socket.off(event, listener));
    };
  }, []);

  const unread = items.filter((n) => !n.read).length;

  function toggleOpen(): void {
    setOpen((wasOpen) => {
      const nowOpen = !wasOpen;
      // Opening the panel acknowledges everything currently listed.
      if (nowOpen && unread > 0) {
        setItems((prev) => prev.map((n) => ({ ...n, read: true })));
      }
      return nowOpen;
    });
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
          <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
            {items.length === 0 ? (
              <li className="px-4 py-3 text-sm text-slate-500">No notifications yet.</li>
            ) : (
              items.map((n, index) => (
                <li key={n._id ?? index} className="px-4 py-3 text-sm text-slate-700">
                  {n.message}
                </li>
              ))
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
