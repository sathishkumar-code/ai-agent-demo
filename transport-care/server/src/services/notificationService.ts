import { Types } from 'mongoose';
import type { Request } from 'express';
import { User, type UserRole } from '../models/user';
import { Notification, type NotificationType } from '../models/notification';
import { userRoom } from '../socket/socketServer';
import type { TransportDocument } from '../models/transport';

/**
 * The minimal Socket.IO surface the notifier needs: `io.to(room).emit(event,
 * payload)`. The real `AppSocketServer` satisfies this, and a test can pass a
 * lightweight fake that records emits. When no emitter is available (e.g. the
 * supertest integration app that never attaches a socket server) notifications
 * are still persisted — only the live push is skipped.
 */
export interface SocketEmitter {
  to(room: string): { emit(event: string, payload: unknown): void };
}

/**
 * Maps each persisted notification type to the Socket.IO event name the client
 * listens for. Kept here so the server side is the single source of truth for
 * the event contract (notif-002 verification step 6).
 */
export const TRANSPORT_EVENT_NAMES: Record<NotificationType, string> = {
  transport_created: 'transport:created',
  transport_approved: 'transport:approved',
  transport_rejected: 'transport:rejected',
  transport_assigned: 'transport:assigned',
  transport_status_changed: 'transport:status_changed',
  transport_cancelled: 'transport:cancelled',
};

/**
 * Reads the Socket.IO server the HTTP entrypoint attached via `app.set('io', io)`
 * (see index.ts). Returns undefined when no socket server is attached — the case
 * in supertest integration tests, where notifications are still persisted.
 */
export function getEmitter(req: Request): SocketEmitter | undefined {
  return req.app.get('io') as SocketEmitter | undefined;
}

/** Returns the ids of every active user in the facility holding one of `roles`. */
async function facilityUserIds(
  facilityId: Types.ObjectId | string,
  roles: UserRole[],
): Promise<string[]> {
  const users = await User.find({
    facilityId: new Types.ObjectId(String(facilityId)),
    role: { $in: roles },
    status: 'active',
  })
    .select('_id')
    .lean();
  return users.map((user) => String(user._id));
}

/** Looks up a resident's name for a notification message; falls back gracefully. */
async function residentName(residentId: Types.ObjectId | string): Promise<string> {
  const resident = await User.findById(residentId).select('name').lean();
  return resident?.name ?? 'a resident';
}

interface NotifyParams {
  emitter?: SocketEmitter;
  type: NotificationType;
  facilityId: Types.ObjectId | string;
  transportId: Types.ObjectId | string;
  /** Candidate recipient ids; empties/duplicates are dropped. */
  recipientIds: (Types.ObjectId | string | undefined | null)[];
  /** Recipient to omit — typically the user who performed the action. */
  excludeUserId?: Types.ObjectId | string;
  message: string;
}

/**
 * Persists one Notification document per distinct recipient and, when a socket
 * emitter is available, pushes the matching Socket.IO event to each recipient's
 * personal room (`user:<userId>`). The acting user is excluded so nobody is
 * notified of their own action. Returns the created documents.
 */
export async function notifyTransportEvent(params: NotifyParams): Promise<void> {
  const facilityObjectId = new Types.ObjectId(String(params.facilityId));
  const relatedId = new Types.ObjectId(String(params.transportId));
  const exclude = params.excludeUserId ? String(params.excludeUserId) : undefined;

  const recipientIds = [
    ...new Set(
      params.recipientIds
        .filter((id): id is Types.ObjectId | string => id !== undefined && id !== null)
        .map((id) => String(id)),
    ),
  ].filter((id) => id !== exclude);

  if (recipientIds.length === 0) {
    return;
  }

  const docs = await Notification.insertMany(
    recipientIds.map((userId) => ({
      userId: new Types.ObjectId(userId),
      facilityId: facilityObjectId,
      type: params.type,
      message: params.message,
      relatedTransportId: relatedId,
      read: false,
    })),
  );

  if (!params.emitter) {
    return;
  }

  const event = TRANSPORT_EVENT_NAMES[params.type];
  for (const doc of docs) {
    params.emitter.to(userRoom(doc.userId.toString())).emit(event, {
      _id: doc.id,
      type: params.type,
      message: params.message,
      relatedTransportId: relatedId.toString(),
      read: false,
      createdAt: doc.createdAt,
    });
  }
}

/**
 * Notifies a facility's admins and case managers that a new transport request
 * was created (transport:created). The creator is excluded, so a staff member
 * scheduling a trip is not notified of their own action.
 */
export async function notifyTransportCreated(
  req: Request,
  transport: TransportDocument,
): Promise<void> {
  try {
    const staffIds = await facilityUserIds(transport.facilityId, ['admin', 'case_manager']);
    const name = await residentName(transport.residentId);
    await notifyTransportEvent({
      emitter: getEmitter(req),
      type: 'transport_created',
      facilityId: transport.facilityId,
      transportId: transport.id,
      recipientIds: staffIds,
      excludeUserId: transport.createdBy,
      message: `New transport request for ${name} on ${transport.date} at ${transport.time}.`,
    });
  } catch (error) {
    console.error('notifyTransportCreated failed:', error);
  }
}

/** Notifies the resident that their request was approved (transport:approved). */
export async function notifyTransportApproved(
  req: Request,
  transport: TransportDocument,
  actorId: string,
): Promise<void> {
  try {
    await notifyTransportEvent({
      emitter: getEmitter(req),
      type: 'transport_approved',
      facilityId: transport.facilityId,
      transportId: transport.id,
      recipientIds: [transport.residentId],
      excludeUserId: actorId,
      message: `Your transport request for ${transport.date} at ${transport.time} was approved.`,
    });
  } catch (error) {
    console.error('notifyTransportApproved failed:', error);
  }
}

/** Notifies the resident that their request was rejected (transport:rejected). */
export async function notifyTransportRejected(
  req: Request,
  transport: TransportDocument,
  actorId: string,
): Promise<void> {
  try {
    const reason = transport.rejectionReason ? `: ${transport.rejectionReason}` : '';
    await notifyTransportEvent({
      emitter: getEmitter(req),
      type: 'transport_rejected',
      facilityId: transport.facilityId,
      transportId: transport.id,
      recipientIds: [transport.residentId],
      excludeUserId: actorId,
      message: `Your transport request for ${transport.date} was rejected${reason}.`,
    });
  } catch (error) {
    console.error('notifyTransportRejected failed:', error);
  }
}

/** Notifies the assigned driver that a transport was assigned to them (transport:assigned). */
export async function notifyTransportAssigned(
  req: Request,
  transport: TransportDocument,
  actorId: string,
): Promise<void> {
  try {
    if (!transport.assignedDriverId) {
      return;
    }
    const name = await residentName(transport.residentId);
    await notifyTransportEvent({
      emitter: getEmitter(req),
      type: 'transport_assigned',
      facilityId: transport.facilityId,
      transportId: transport.id,
      recipientIds: [transport.assignedDriverId],
      excludeUserId: actorId,
      message: `You have been assigned a transport for ${name} on ${transport.date} at ${transport.time}.`,
    });
  } catch (error) {
    console.error('notifyTransportAssigned failed:', error);
  }
}

/**
 * Notifies all relevant parties — the facility's admins/case managers and the
 * resident — that a transport's status changed (transport:status_changed). The
 * acting driver is excluded.
 */
export async function notifyTransportStatusChanged(
  req: Request,
  transport: TransportDocument,
  actorId: string,
): Promise<void> {
  try {
    const staffIds = await facilityUserIds(transport.facilityId, ['admin', 'case_manager']);
    const readableStatus = transport.status.replace(/_/g, ' ');
    await notifyTransportEvent({
      emitter: getEmitter(req),
      type: 'transport_status_changed',
      facilityId: transport.facilityId,
      transportId: transport.id,
      recipientIds: [...staffIds, transport.residentId],
      excludeUserId: actorId,
      message: `Transport on ${transport.date} at ${transport.time} is now ${readableStatus}.`,
    });
  } catch (error) {
    console.error('notifyTransportStatusChanged failed:', error);
  }
}

/**
 * Notifies all relevant parties — the facility's admins/case managers, the
 * resident, and any assigned driver — that a transport was cancelled
 * (transport:cancelled). The user who cancelled is excluded.
 */
export async function notifyTransportCancelled(
  req: Request,
  transport: TransportDocument,
  actorId: string,
): Promise<void> {
  try {
    const staffIds = await facilityUserIds(transport.facilityId, ['admin', 'case_manager']);
    await notifyTransportEvent({
      emitter: getEmitter(req),
      type: 'transport_cancelled',
      facilityId: transport.facilityId,
      transportId: transport.id,
      recipientIds: [...staffIds, transport.residentId, transport.assignedDriverId],
      excludeUserId: actorId,
      message: `Transport on ${transport.date} at ${transport.time} was cancelled.`,
    });
  } catch (error) {
    console.error('notifyTransportCancelled failed:', error);
  }
}
