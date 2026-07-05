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
import { Transport, type TransportStatus } from '../models/transport';
import { signAccessToken } from '../utils/jwt';

/**
 * Exercises PUT /api/transports/:id/status end-to-end against an in-memory MongoDB,
 * covering every verification step of driver-002 (Driver updates transport status):
 *
 *  1. Assigned driver sets a scheduled trip → in_progress → 200, status 'in_progress'.
 *  2. Assigned driver sets an in_progress trip → completed → 200, status 'completed'.
 *  3. Setting in_progress on a completed trip → 400 { error: 'Invalid status transition' }.
 *  4. A different driver → 403 { error: 'Not assigned to this transport' }.
 *  5. Setting cancelled (drivers cannot cancel) → 400.
 *
 * Also confirms facility scoping (a cross-facility trip is invisible → 404),
 * super_admin exclusion (403), staff/resident role rejection (403 in middleware),
 * auth (401), an unassigned (no-driver) trip (403), and that no passwordHash leaks.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('PUT /api/transports/:id/status (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let adminId: string;
  let aliceId: string;
  let physicianTypeId: string;
  let driverId: string;
  let otherDriverId: string;
  let adminToken: string;
  let aliceToken: string;
  let driverToken: string;
  let otherDriverToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping transport status integration tests — could not start in-memory MongoDB: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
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

  /**
   * Creates a fresh trip for Alice in the given status, assigned to `driver` by
   * default (pass a driver id to assign someone else, or undefined to leave it
   * unassigned), and returns its id.
   */
  async function createTrip(
    status: TransportStatus,
    assignedDriverId: string | undefined = driverId,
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
      assignedDriverId: assignedDriverId
        ? new mongoose.Types.ObjectId(assignedDriverId)
        : undefined,
      createdBy: new mongoose.Types.ObjectId(adminId),
    });
    return transport.id;
  }

  beforeEach(async () => {
    if (!mongod) return;
    await Facility.deleteMany({});
    await User.deleteMany({});
    await TransportType.deleteMany({});
    await Transport.deleteMany({});

    const facility = await Facility.create({
      name: 'Sunrise Care',
      address: '123 Main St',
      phone: '555-0100',
      status: 'active',
    });
    facilityId = facility.id;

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
        medicalNeeds: { wheelchair: true, oxygen: false, ambulatoryStatus: 'limited_mobility' },
        emergencyContact: { name: 'Bob Family', phone: '555-0200', relationship: 'Son' },
      },
    });
    aliceId = alice.id;

    const driver = await User.create({
      username: 'dan',
      passwordHash,
      role: 'driver',
      name: 'Dan Driver',
      facilityId: facility._id,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    driverId = driver.id;

    const otherDriver = await User.create({
      username: 'derek',
      passwordHash,
      role: 'driver',
      name: 'Derek Driver',
      facilityId: facility._id,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    otherDriverId = otherDriver.id;

    const physicianType = await TransportType.create({
      name: 'Physician Visit',
      facilityId: facility._id,
      status: 'active',
    });
    physicianTypeId = physicianType.id;

    adminToken = signAccessToken({ userId: admin.id, role: 'admin', facilityId });
    aliceToken = signAccessToken({ userId: alice.id, role: 'resident', facilityId });
    driverToken = signAccessToken({ userId: driver.id, role: 'driver', facilityId });
    otherDriverToken = signAccessToken({ userId: otherDriver.id, role: 'driver', facilityId });
  });

  it('lets the assigned driver start a scheduled trip → in_progress (step 1)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    const id = await createTrip('scheduled');

    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('in_progress');
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('in_progress');
  });

  it('lets the assigned driver complete an in_progress trip → completed (step 2)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    const id = await createTrip('in_progress');

    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'completed' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('completed');
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('completed');
  });

  it('rejects starting a completed trip → 400 Invalid status transition (step 3)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    const id = await createTrip('completed');

    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid status transition' });
    // Untouched — still completed.
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('completed');
  });

  it('refuses a driver who is not assigned to the trip → 403 (step 4)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTrip('scheduled');

    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${otherDriverToken}`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Not assigned to this transport' });
    // Untouched — still scheduled. otherDriverId is referenced to document the actor.
    expect(otherDriverId).toBeTruthy();
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('scheduled');
  });

  it('refuses to cancel — drivers cannot cancel → 400 (step 5)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTrip('scheduled');

    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'cancelled' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid status transition' });
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('scheduled');
  });

  it('rejects an unknown status value → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTrip('scheduled');

    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'nonsense' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid status transition' });
  });

  it('rejects starting an approved (not yet scheduled) trip → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTrip('approved');

    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid status transition' });
  });

  it('rejects completing a scheduled trip that never started → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTrip('scheduled');

    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'completed' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid status transition' });
  });

  it('refuses a trip with no assigned driver → 403', async ({ skip }) => {
    if (!mongod) return skip();
    // Built directly (not via createTrip) so no driver is assigned at all.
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
      status: 'scheduled',
      createdBy: new mongoose.Types.ObjectId(adminId),
    });

    const res = await request(app)
      .put(`/api/transports/${transport.id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Not assigned to this transport' });
  });

  it('does not act on a trip in another facility → 404', async ({ skip }) => {
    if (!mongod) return skip();
    const otherFacility = await Facility.create({
      name: 'Evergreen Lodge',
      address: '9 Oak Ave',
      phone: '555-0900',
      status: 'active',
    });
    const otherResident = await User.create({
      username: 'olive',
      passwordHash: await bcrypt.hash('Pass@123', 12),
      role: 'resident',
      name: 'Olive Other',
      facilityId: otherFacility._id,
      status: 'active',
      residentProfile: {
        dob: new Date('1938-01-01'),
        roomNumber: '201',
        admissionDate: new Date('2026-03-01'),
        medicalNeeds: { wheelchair: false, oxygen: false, ambulatoryStatus: 'ambulatory' },
        emergencyContact: { name: 'Next', phone: '555-1000', relationship: 'Niece' },
      },
    });
    const otherType = await TransportType.create({
      name: 'Physician Visit',
      facilityId: otherFacility._id,
      status: 'active',
    });
    const otherTransport = await Transport.create({
      facilityId: otherFacility._id,
      residentId: otherResident._id,
      transportTypeId: otherType._id,
      date: '2026-08-11',
      time: '09:00',
      pickupLocation: 'Evergreen Lodge',
      dropoffLocation: 'Elsewhere',
      returnNeeded: false,
      outsideAgency: false,
      medicalNeeds: needs,
      status: 'scheduled',
      assignedDriverId: new mongoose.Types.ObjectId(driverId),
      createdBy: otherResident._id,
    });

    // The Sunrise driver cannot touch Evergreen's trip — it is invisible.
    const res = await request(app)
      .put(`/api/transports/${otherTransport.id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport not found' });
  });

  it('returns 404 for a non-existent transport id', async ({ skip }) => {
    if (!mongod) return skip();
    const missingId = new mongoose.Types.ObjectId().toString();
    const res = await request(app)
      .put(`/api/transports/${missingId}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport not found' });
  });

  it('refuses a staff member (admin) — driver-only route → 403', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTrip('scheduled');
    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('refuses a resident — driver-only route → 403', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTrip('scheduled');
    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 403 for a super_admin (no facility scope)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTrip('scheduled');
    // A super_admin cannot hold the driver role, so the driver-only route refuses it
    // in middleware before the controller's facility check — either way it is 403.
    const token = signAccessToken({ userId: adminId, role: 'super_admin', facilityId: null });

    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTrip('scheduled');
    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('does not leak passwordHash in the response', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTrip('scheduled');
    const res = await request(app)
      .put(`/api/transports/${id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'in_progress' });

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(JSON.stringify(res.body)).not.toContain('Pass@123');
  });
});
