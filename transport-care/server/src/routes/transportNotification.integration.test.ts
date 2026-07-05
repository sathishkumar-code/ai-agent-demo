import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';

// Deterministic JWT secrets so the tests can mint tokens the middleware verifies.
vi.mock('../config/env', () => ({
  env: {
    jwtSecret: 'test-access-secret',
    jwtRefreshSecret: 'test-refresh-secret',
  },
}));

import { createApp } from '../app';
import { Facility } from '../models/facility';
import { User } from '../models/user';
import { TransportType } from '../models/transportType';
import { Transport } from '../models/transport';
import { Notification } from '../models/notification';
import { signAccessToken } from '../utils/jwt';

/**
 * Records every Socket.IO emit so tests can assert real-time delivery. Satisfies
 * the `SocketEmitter` shape the notification service expects (`io.to(room).emit`)
 * and is attached to the app via `app.set('io', fakeIo)`, exactly as index.ts
 * attaches the real Socket.IO server.
 */
interface Emitted {
  room: string;
  event: string;
  payload: Record<string, unknown>;
}

/**
 * Exercises transport-event notifications end-to-end against an in-memory
 * MongoDB, covering every verification step of notif-002:
 *
 *  1. A resident creating a request → transport:created to admin + case_manager.
 *  2. Approval → transport:approved to the resident.
 *  3. Driver assignment → transport:assigned to the driver.
 *  4. Driver status change → transport:status_changed to admin/case_manager/resident.
 *  5. Every event persists a Notification { userId, facilityId, type, message,
 *     relatedTransportId, read:false }.
 *  6. All six event types fire: created/approved/rejected/assigned/status_changed/cancelled.
 *
 * Also confirms facility scoping (a cross-facility staff member is never
 * notified) and that the acting user is excluded from their own notification.
 */
describe('transport-event notifications (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let emitted: Emitted[] = [];
  const fakeIo = {
    to(room: string) {
      return {
        emit(event: string, payload: unknown) {
          emitted.push({ room, event, payload: payload as Record<string, unknown> });
        },
      };
    },
  };

  let facilityId: string;
  let adminId: string;
  let caseManagerId: string;
  let aliceId: string;
  let driverId: string;
  let physicianTypeId: string;
  let otherAdminId: string;
  let adminToken: string;
  let aliceToken: string;
  let driverToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping transport notification integration tests — could not start in-memory MongoDB: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    app.set('io', fakeIo);
  }, 120_000);

  afterAll(async () => {
    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  const needs = {
    wheelchair: false,
    oxygen: false,
    ambulatoryStatus: 'ambulatory' as const,
    specialInstructions: '',
  };

  /** Creates a transport directly in a given status and returns its id. */
  async function seedTransport(
    status: string,
    assignedDriver = false,
  ): Promise<string> {
    const transport = await Transport.create({
      facilityId: new mongoose.Types.ObjectId(facilityId),
      residentId: new mongoose.Types.ObjectId(aliceId),
      transportTypeId: new mongoose.Types.ObjectId(physicianTypeId),
      date: '2026-08-10',
      time: '09:00',
      pickupLocation: 'Sunrise Care',
      dropoffLocation: 'Dr. Smith Office',
      returnNeeded: false,
      outsideAgency: false,
      medicalNeeds: needs,
      status,
      createdBy: new mongoose.Types.ObjectId(aliceId),
      assignedDriverId: assignedDriver ? new mongoose.Types.ObjectId(driverId) : undefined,
    });
    return transport.id;
  }

  beforeEach(async () => {
    if (!mongod) return;
    await Facility.deleteMany({});
    await User.deleteMany({});
    await TransportType.deleteMany({});
    await Transport.deleteMany({});
    await Notification.deleteMany({});
    emitted = [];

    const facility = await Facility.create({
      name: 'Sunrise Care',
      address: '123 Main St',
      phone: '555-0100',
      status: 'active',
    });
    facilityId = facility.id;

    const otherFacility = await Facility.create({
      name: 'Evergreen Lodge',
      address: '9 Oak Ave',
      phone: '555-0900',
      status: 'active',
    });

    const passwordHash = await bcrypt.hash('Pass@123', 12);

    const admin = await User.create({
      username: 'ada',
      passwordHash,
      role: 'admin',
      name: 'Ada Admin',
      facilityId: facility._id,
      status: 'active',
    });
    adminId = admin.id;

    const caseManager = await User.create({
      username: 'cara',
      passwordHash,
      role: 'case_manager',
      name: 'Cara Case',
      facilityId: facility._id,
      status: 'active',
    });
    caseManagerId = caseManager.id;

    const alice = await User.create({
      username: 'alice',
      passwordHash,
      role: 'resident',
      name: 'Alice Resident',
      facilityId: facility._id,
      status: 'active',
      residentProfile: {
        dob: new Date('1945-03-15'),
        roomNumber: '101',
        admissionDate: new Date('2026-01-10'),
        medicalNeeds: { wheelchair: false, oxygen: false, ambulatoryStatus: 'ambulatory' },
        emergencyContact: { name: 'Bob Family', phone: '555-0200', relationship: 'Son' },
      },
    });
    aliceId = alice.id;

    const driver = await User.create({
      username: 'dave',
      passwordHash,
      role: 'driver',
      name: 'Dave Driver',
      facilityId: facility._id,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    driverId = driver.id;

    // A staff member of another facility — must never be notified (facility scope).
    const otherAdmin = await User.create({
      username: 'olive',
      passwordHash,
      role: 'admin',
      name: 'Olive Other',
      facilityId: otherFacility._id,
      status: 'active',
    });
    otherAdminId = otherAdmin.id;

    const physicianType = await TransportType.create({
      name: 'Physician Visit',
      facilityId: facility._id,
      status: 'active',
    });
    physicianTypeId = physicianType.id;

    adminToken = signAccessToken({ userId: admin.id, role: 'admin', facilityId });
    aliceToken = signAccessToken({ userId: alice.id, role: 'resident', facilityId });
    driverToken = signAccessToken({ userId: driver.id, role: 'driver', facilityId });
  });

  /** Returns the socket events emitted for a given event name. */
  function eventsOf(name: string): Emitted[] {
    return emitted.filter((e) => e.event === name);
  }

  it('notifies admin + case_manager when a resident creates a request (step 1)', async ({
    skip,
  }) => {
    if (!mongod) return skip();

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        transportTypeId: physicianTypeId,
        date: '2026-08-10',
        time: '09:00',
        pickupLocation: 'Sunrise Care',
        dropoffLocation: 'Dr. Smith Office',
        returnNeeded: false,
      });
    expect(res.status).toBe(201);
    const transportId = res.body._id as string;

    // Persisted: one transport_created per staff member, read:false, scoped.
    const docs = await Notification.find({ type: 'transport_created' }).lean();
    const notifiedIds = docs.map((d) => String(d.userId)).sort();
    expect(notifiedIds).toEqual([adminId, caseManagerId].sort());
    docs.forEach((d) => {
      expect(d.read).toBe(false);
      expect(String(d.facilityId)).toBe(facilityId);
      expect(String(d.relatedTransportId)).toBe(transportId);
      expect(d.message).toContain('Alice Resident');
    });

    // The creating resident is never notified of their own action.
    expect(notifiedIds).not.toContain(aliceId);
    // A staff member in another facility is never notified (facility scope).
    const otherDocs = await Notification.find({ userId: otherAdminId }).lean();
    expect(otherDocs).toHaveLength(0);

    // Emitted in real time to each staff member's personal room.
    const created = eventsOf('transport:created');
    expect(created.map((e) => e.room).sort()).toEqual(
      [`user:${adminId}`, `user:${caseManagerId}`].sort(),
    );
    created.forEach((e) => {
      expect(e.payload.type).toBe('transport_created');
      expect(e.payload.read).toBe(false);
    });
  });

  it('notifies the resident when a request is approved (step 2)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await seedTransport('pending_approval');

    const res = await request(app)
      .put(`/api/transports/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(res.status).toBe(200);

    const docs = await Notification.find({ type: 'transport_approved' }).lean();
    expect(docs).toHaveLength(1);
    expect(String(docs[0].userId)).toBe(aliceId);
    expect(docs[0].read).toBe(false);
    expect(String(docs[0].relatedTransportId)).toBe(id);

    const approved = eventsOf('transport:approved');
    expect(approved).toHaveLength(1);
    expect(approved[0].room).toBe(`user:${aliceId}`);
  });

  it('notifies the driver when a driver is assigned (step 3)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await seedTransport('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: driverId });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('scheduled');

    const docs = await Notification.find({ type: 'transport_assigned' }).lean();
    expect(docs).toHaveLength(1);
    expect(String(docs[0].userId)).toBe(driverId);
    expect(docs[0].read).toBe(false);

    const assigned = eventsOf('transport:assigned');
    expect(assigned).toHaveLength(1);
    expect(assigned[0].room).toBe(`user:${driverId}`);
  });

  it('notifies staff + resident when the driver changes status (step 4)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await seedTransport('scheduled', true);

    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'in_progress' });
    expect(res.status).toBe(200);

    const docs = await Notification.find({ type: 'transport_status_changed' }).lean();
    const notifiedIds = docs.map((d) => String(d.userId)).sort();
    // Admin, case manager, and the resident — but not the acting driver.
    expect(notifiedIds).toEqual([adminId, caseManagerId, aliceId].sort());
    expect(notifiedIds).not.toContain(driverId);
    docs.forEach((d) => {
      expect(d.read).toBe(false);
      expect(d.message).toContain('in progress');
    });

    const statusEvents = eventsOf('transport:status_changed');
    expect(statusEvents.map((e) => e.room).sort()).toEqual(
      [`user:${adminId}`, `user:${caseManagerId}`, `user:${aliceId}`].sort(),
    );
  });

  it('notifies the resident when a request is rejected (step 6: rejected)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await seedTransport('pending_approval');

    const res = await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'No driver available' });
    expect(res.status).toBe(200);

    const docs = await Notification.find({ type: 'transport_rejected' }).lean();
    expect(docs).toHaveLength(1);
    expect(String(docs[0].userId)).toBe(aliceId);
    expect(docs[0].message).toContain('No driver available');

    const rejected = eventsOf('transport:rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0].room).toBe(`user:${aliceId}`);
  });

  it('notifies all relevant parties when a request is cancelled (step 6: cancelled)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    const id = await seedTransport('scheduled', true);

    const res = await request(app)
      .put(`/api/transports/${id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(res.status).toBe(200);

    const docs = await Notification.find({ type: 'transport_cancelled' }).lean();
    const notifiedIds = docs.map((d) => String(d.userId)).sort();
    // Case manager, resident, and assigned driver — but not the acting admin.
    expect(notifiedIds).toEqual([caseManagerId, aliceId, driverId].sort());
    expect(notifiedIds).not.toContain(adminId);

    const cancelled = eventsOf('transport:cancelled');
    expect(cancelled.map((e) => e.room).sort()).toEqual(
      [`user:${caseManagerId}`, `user:${aliceId}`, `user:${driverId}`].sort(),
    );
  });

  it('emits all six transport event types across the lifecycle (step 6)', async ({ skip }) => {
    if (!mongod) return skip();

    // created
    const create = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({
        transportTypeId: physicianTypeId,
        date: '2026-08-10',
        time: '09:00',
        pickupLocation: 'Sunrise Care',
        dropoffLocation: 'Dr. Smith Office',
        returnNeeded: false,
      });
    const id = create.body._id as string;

    // approved
    await request(app)
      .put(`/api/transports/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    // assigned (→ scheduled)
    await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: driverId });
    // status_changed
    await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'in_progress' });
    // cancelled
    await request(app)
      .put(`/api/transports/${id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    // rejected — needs a separate pending request.
    const pendingId = await seedTransport('pending_approval');
    await request(app)
      .put(`/api/transports/${pendingId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'Duplicate' });

    const eventNames = new Set(emitted.map((e) => e.event));
    expect(eventNames).toEqual(
      new Set([
        'transport:created',
        'transport:approved',
        'transport:assigned',
        'transport:status_changed',
        'transport:cancelled',
        'transport:rejected',
      ]),
    );

    // And the same six persisted notification types exist.
    const persistedTypes = new Set((await Notification.find().lean()).map((d) => d.type));
    expect(persistedTypes).toEqual(
      new Set([
        'transport_created',
        'transport_approved',
        'transport_assigned',
        'transport_status_changed',
        'transport_cancelled',
        'transport_rejected',
      ]),
    );
  });
});
