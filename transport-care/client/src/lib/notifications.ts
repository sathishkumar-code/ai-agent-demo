import { ApiError, apiFetch } from './api';

/**
 * A persisted notification as returned by the API (notif-003). `relatedTransportId`
 * lets the bell deep-link to the transport that triggered it.
 */
export interface Notification {
  _id: string;
  type: string;
  message: string;
  relatedTransportId?: string;
  read: boolean;
  createdAt: string;
}

/**
 * GET /api/notifications — the logged-in user's notifications, newest first,
 * paginated (notif-003). Scoped server-side to the caller's own account. Surfaces
 * the server's error message via ApiError.
 */
export async function listNotifications(page = 1, limit = 20): Promise<Notification[]> {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  const res = await apiFetch(`/api/notifications?${params.toString()}`);
  const data = (await res.json().catch(() => [])) as Notification[] | { error?: string };

  if (!res.ok) {
    const message = (data as { error?: string }).error ?? 'Failed to load notifications.';
    throw new ApiError(res.status, message);
  }

  return Array.isArray(data) ? data : [];
}

/**
 * GET /api/notifications/unread-count — the count of the caller's unread
 * notifications (notif-003). Surfaces the server's error message via ApiError.
 */
export async function getUnreadCount(): Promise<number> {
  const res = await apiFetch('/api/notifications/unread-count');
  const data = (await res.json().catch(() => ({}))) as { count?: number; error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to load unread count.');
  }

  return typeof data.count === 'number' ? data.count : 0;
}

/**
 * PUT /api/notifications/:id/read — marks a single notification read (notif-003).
 * Returns the updated notification. Surfaces the server's error message via
 * ApiError.
 */
export async function markNotificationRead(id: string): Promise<Notification> {
  const res = await apiFetch(`/api/notifications/${id}/read`, { method: 'PUT' });
  const data = (await res.json().catch(() => ({}))) as Notification & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to mark notification read.');
  }

  return data;
}

/**
 * PUT /api/notifications/read-all — marks all of the caller's unread
 * notifications read (notif-003). Surfaces the server's error message via
 * ApiError.
 */
export async function markAllNotificationsRead(): Promise<void> {
  const res = await apiFetch('/api/notifications/read-all', { method: 'PUT' });

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, data.error ?? 'Failed to mark notifications read.');
  }
}
