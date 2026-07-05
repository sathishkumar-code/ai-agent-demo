import mongoose, { type Document, type Model, Schema, type Types } from 'mongoose';

/**
 * The notification types raised by transport mutations (notif-002). Each maps to
 * a Socket.IO event the client listens for (see notificationService.ts):
 *  transport_created → transport:created, transport_approved → transport:approved,
 *  and so on. Persisting the type alongside the socket emit means a notification
 *  is durable even if the recipient is offline when the event fires.
 */
export const NOTIFICATION_TYPES = [
  'transport_created',
  'transport_approved',
  'transport_rejected',
  'transport_assigned',
  'transport_status_changed',
  'transport_cancelled',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface NotificationAttributes {
  /** The user this notification is addressed to (emitted to their personal room). */
  userId: Types.ObjectId;
  /** Facility the notification belongs to — every query is facility-scoped. */
  facilityId: Types.ObjectId;
  type: NotificationType;
  /** Human-readable summary shown to the recipient. */
  message: string;
  /** The transport that triggered the notification, so the UI can deep-link to it. */
  relatedTransportId?: Types.ObjectId;
  /** Unread until the recipient acknowledges it. Always false on creation. */
  read: boolean;
}

export interface NotificationDocument extends NotificationAttributes, Document {
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema<NotificationDocument>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    facilityId: { type: Schema.Types.ObjectId, ref: 'Facility', required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    message: { type: String, required: true },
    relatedTransportId: { type: Schema.Types.ObjectId, ref: 'Transport' },
    read: { type: Boolean, default: false },
  },
  { timestamps: true, versionKey: false },
);

export const Notification: Model<NotificationDocument> =
  (mongoose.models.Notification as Model<NotificationDocument>) ??
  mongoose.model<NotificationDocument>('Notification', notificationSchema);
