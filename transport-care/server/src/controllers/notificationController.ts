import { Types } from 'mongoose';
import type { Request, Response } from 'express';
import { Notification, type NotificationDocument } from '../models/notification';

/** Default and maximum page sizes for the paginated notification list. */
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/** True when a string is a well-formed Mongo ObjectId. */
function isValidObjectId(value: unknown): value is string {
  return typeof value === 'string' && Types.ObjectId.isValid(value);
}

/**
 * Parses a positive-integer query param, falling back to `fallback` when the
 * value is absent, non-numeric, or below 1. Guards against query-object
 * injection by only accepting a plain string.
 */
function positiveInt(value: unknown, fallback: number): number {
  if (typeof value !== 'string') {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback;
}

/** Shapes a stored notification into the API projection. */
function toNotificationResponse(doc: NotificationDocument): Record<string, unknown> {
  return {
    _id: doc.id,
    type: doc.type,
    message: doc.message,
    relatedTransportId: doc.relatedTransportId?.toString(),
    read: doc.read,
    createdAt: doc.createdAt,
  };
}

/**
 * Reads the user + facility scope from the authenticated token. Every
 * notification query is scoped by BOTH the owning `userId` and `facilityId`, so
 * a user only ever sees their own notifications and never any from another
 * facility. Returns null (and the caller responds 403) for the global
 * super_admin, which has no facility and therefore no facility-internal data.
 */
function scopeOf(req: Request): { userId: Types.ObjectId; facilityId: Types.ObjectId } | null {
  const userId = req.user?.userId;
  const facilityId = req.user?.facilityId;
  if (!userId || !facilityId) {
    return null;
  }
  return {
    userId: new Types.ObjectId(userId),
    facilityId: new Types.ObjectId(facilityId),
  };
}

/**
 * GET /api/notifications?page=&limit=
 *
 * Returns the logged-in user's notifications, newest first, as a paginated
 * array (notif-003). Scoped to the caller's own `userId` and `facilityId` from
 * the JWT. `page` defaults to 1 and `limit` to 20 (capped at 100).
 */
export async function listNotifications(req: Request, res: Response): Promise<Response> {
  const scope = scopeOf(req);
  if (!scope) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const page = positiveInt(req.query.page, 1);
  const limit = Math.min(positiveInt(req.query.limit, DEFAULT_LIMIT), MAX_LIMIT);
  const skip = (page - 1) * limit;

  const notifications = await Notification.find({
    userId: scope.userId,
    facilityId: scope.facilityId,
  })
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit);

  return res.status(200).json(notifications.map(toNotificationResponse));
}

/**
 * GET /api/notifications/unread-count
 *
 * Returns { count: N } — the number of unread notifications for the logged-in
 * user, scoped to their own `userId` and `facilityId` (notif-003).
 */
export async function unreadCount(req: Request, res: Response): Promise<Response> {
  const scope = scopeOf(req);
  if (!scope) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const count = await Notification.countDocuments({
    userId: scope.userId,
    facilityId: scope.facilityId,
    read: false,
  });

  return res.status(200).json({ count });
}

/**
 * PUT /api/notifications/:id/read
 *
 * Marks a single notification read (notif-003). The update is scoped to the
 * caller's own `userId` and `facilityId`, so a user can only mark their own
 * notifications — a missing, cross-facility, or someone else's id returns 404.
 */
export async function markNotificationRead(req: Request, res: Response): Promise<Response> {
  const scope = scopeOf(req);
  if (!scope) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(404).json({ error: 'Notification not found' });
  }

  const notification = await Notification.findOneAndUpdate(
    { _id: new Types.ObjectId(id), userId: scope.userId, facilityId: scope.facilityId },
    { $set: { read: true } },
    { new: true },
  );

  if (!notification) {
    return res.status(404).json({ error: 'Notification not found' });
  }

  return res.status(200).json(toNotificationResponse(notification));
}

/**
 * PUT /api/notifications/read-all
 *
 * Marks all of the logged-in user's unread notifications read (notif-003).
 * Scoped to the caller's own `userId` and `facilityId`. Returns the number of
 * notifications updated.
 */
export async function markAllNotificationsRead(req: Request, res: Response): Promise<Response> {
  const scope = scopeOf(req);
  if (!scope) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const result = await Notification.updateMany(
    { userId: scope.userId, facilityId: scope.facilityId, read: false },
    { $set: { read: true } },
  );

  return res.status(200).json({ updated: result.modifiedCount });
}
