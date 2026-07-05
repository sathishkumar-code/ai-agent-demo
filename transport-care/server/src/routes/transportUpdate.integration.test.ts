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
 * Exercises PUT /api/transports/:id end-to-end against an in-memory MongoDB,
 * covering every verification step of transport-008 (Edit a transport request):
 *
 *  1. Admin edits dropoffLocation + date → 200 with the updated values.
 *  2. Editing a 'completed' request → 400
 *     { error: 'Cannot edit completed or cancelled requests' }.
 *  3. Editing a 'cancelled' request → 400 (same message).
 *  4. Resident → 403 (role guard in middleware).
 *  5. Driver → 403 (role guard in middleware).
 *
 * Also confirms case_manager access, the approved→scheduled auto-transition when a
 * driver is assigned, partial-update semantics, transport-type/driver validation,
 * future-date enforcement, facility scoping (a cross-facility request is invisible
 * → 404), super_admin exclusion (403), auth (401), and that no passwordHash leaks.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('PUT /api/transports/:id (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let adminId: string;
  let caseManagerId: string;
  let driverId: string;
  let aliceId: string;
  let physicianTypeId: string;
  let bankTypeId: string;
  let inactiveTypeId: string;
  let adminToken: string;
  let caseManagerToken: string;
  let residentToken: string;
  let driverToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping transport update integration tests — could not start in-memory MongoDB: ${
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

  /** Creates a fresh request for Alice in the given status and returns its id. */
  async function createTransportWithStatus(
    status: TransportStatus,
    overrides: Record<string, unknown> = {},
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
      createdBy: new mongoose.Types.ObjectId(adminId),
      ...overrides,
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

    const caseManager = await User.create({
      username: 'cara',
      passwordHash,
      role: 'case_manager',
      name: 'Cara Case',
      facilityId: facility._id,
      status: 'active',
    });
    caseManagerId = caseManager.id;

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

    const physicianType = await TransportType.create({
      name: 'Physician Visit',
      facilityId: facility._id,
      status: 'active',
    });
    physicianTypeId = physicianType.id;

    const bankType = await TransportType.create({
      name: 'Bank Visit',
      facilityId: facility._id,
      status: 'active',
    });
    bankTypeId = bankType.id;

    const inactiveType = await TransportType.create({
      name: 'Retired Type',
      facilityId: facility._id,
      status: 'inactive',
    });
    inactiveTypeId = inactiveType.id;

    adminToken = signAccessToken({ userId: admin.id, role: 'admin', facilityId });
    caseManagerToken = signAccessToken({
      userId: caseManager.id,
      role: 'case_manager',
      facilityId,
    });
    residentToken = signAccessToken({ userId: alice.id, role: 'resident', facilityId });
    driverToken = signAccessToken({ userId: driver.id, role: 'driver', facilityId });
  });

  it('lets an admin edit dropoffLocation and date → 200 with updated values (step 1)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dropoffLocation: 'New Clinic', date: '2026-07-15' });

    expect(res.status).toBe(200);
    expect(res.body.dropoffLocation).toBe('New Clinic');
    expect(res.body.date).toBe('2026-07-15');
    // Untouched fields are preserved (partial update).
    expect(res.body.pickupLocation).toBe('Sunrise Care');
    expect(res.body.time).toBe('09:00');

    // Persisted.
    const stored = await Transport.findById(id);
    expect(stored?.dropoffLocation).toBe('New Clinic');
    expect(stored?.date).toBe('2026-07-15');
  });

  it('refuses to edit a completed request → 400 (step 2)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('completed');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dropoffLocation: 'New Clinic' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Cannot edit completed or cancelled requests' });
    // Untouched.
    const stored = await Transport.findById(id);
    expect(stored?.dropoffLocation).toBe('Dr. Smith Office');
  });

  it('refuses to edit a cancelled request → 400 (step 3)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('cancelled');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dropoffLocation: 'New Clinic' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Cannot edit completed or cancelled requests' });
  });

  it('forbids a resident from editing → 403 (step 4)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${residentToken}`)
      .send({ dropoffLocation: 'New Clinic' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
    // Untouched.
    const stored = await Transport.findById(id);
    expect(stored?.dropoffLocation).toBe('Dr. Smith Office');
  });

  it('forbids a driver from editing → 403 (step 5)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ dropoffLocation: 'New Clinic' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('lets a case_manager edit a request', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('scheduled', {
      assignedDriverId: new mongoose.Types.ObjectId(driverId),
    });

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${caseManagerToken}`)
      .send({ notes: 'Bring paperwork' });

    expect(res.status).toBe(200);
    expect(res.body.notes).toBe('Bring paperwork');
    // caseManagerId is referenced to document the acting editor is the case manager.
    expect(caseManagerId).toBeTruthy();
  });

  it('auto-transitions an approved request to scheduled when a driver is assigned', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: driverId });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('scheduled');
    expect(res.body.assignedDriverId).toBe(driverId);

    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('scheduled');
  });

  it('does not change a pending_approval status when a driver is assigned', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('pending_approval');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: driverId });

    // The auto-transition only applies to an approved request; pending stays pending.
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('pending_approval');
    expect(res.body.assignedDriverId).toBe(driverId);
  });

  it('edits the transport type to another active type', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ transportTypeId: bankTypeId });

    expect(res.status).toBe(200);
    expect(res.body.transportTypeId).toBe(bankTypeId);
  });

  it('rejects an inactive transport type → 404', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ transportTypeId: inactiveTypeId });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport type not found' });
  });

  it('rejects an unavailable driver → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');
    // Flip the driver to unavailable.
    await User.updateOne(
      { _id: driverId },
      { $set: { 'driverProfile.isAvailable': false } },
    );

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: driverId });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Assigned driver is not available' });
  });

  it('unassigns the driver when assignedDriverId is empty', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('scheduled', {
      assignedDriverId: new mongoose.Types.ObjectId(driverId),
    });

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: '' });

    expect(res.status).toBe(200);
    expect(res.body.assignedDriverId).toBeUndefined();
    const stored = await Transport.findById(id);
    expect(stored?.assignedDriverId).toBeUndefined();
  });

  it('edits medicalNeeds, returnNeeded and returnTime together', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        returnNeeded: true,
        returnTime: '15:30',
        medicalNeeds: {
          wheelchair: true,
          oxygen: true,
          ambulatoryStatus: 'non_ambulatory',
          specialInstructions: 'Bring oxygen tank',
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.returnNeeded).toBe(true);
    expect(res.body.returnTime).toBe('15:30');
    expect(res.body.medicalNeeds).toEqual({
      wheelchair: true,
      oxygen: true,
      ambulatoryStatus: 'non_ambulatory',
      specialInstructions: 'Bring oxygen tank',
    });
  });

  it('clears the return time when returnNeeded is turned off', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved', {
      returnNeeded: true,
      returnTime: '15:30',
    });

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ returnNeeded: false });

    expect(res.status).toBe(200);
    expect(res.body.returnNeeded).toBe(false);
    expect(res.body.returnTime).toBeUndefined();
  });

  it('rejects a past date → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ date: '2020-01-01' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Transport date must be in the future' });
  });

  it('rejects a blank pickupLocation → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ pickupLocation: '   ' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'pickupLocation is required' });
  });

  it('does not edit a request in another facility → 404', async ({ skip }) => {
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
      status: 'approved',
      createdBy: otherResident._id,
    });

    const res = await request(app)
      .put(`/api/transports/${otherTransport.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dropoffLocation: 'New Clinic' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport not found' });
  });

  it('returns 404 for a non-existent transport id', async ({ skip }) => {
    if (!mongod) return skip();
    const missingId = new mongoose.Types.ObjectId().toString();
    const res = await request(app)
      .put(`/api/transports/${missingId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dropoffLocation: 'New Clinic' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport not found' });
  });

  it('returns 403 for a super_admin (no facility scope)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');
    const token = signAccessToken({ userId: adminId, role: 'super_admin', facilityId: null });

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ dropoffLocation: 'New Clinic' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');
    const res = await request(app)
      .put(`/api/transports/${id}`)
      .send({ dropoffLocation: 'New Clinic' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('does not leak passwordHash in the response', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');
    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dropoffLocation: 'New Clinic' });

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(JSON.stringify(res.body)).not.toContain('Pass@123');
  });
});
