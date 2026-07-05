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
 * Exercises driver assignment / reassignment via PUT /api/transports/:id and the
 * available-driver dropdown source GET /api/staff/drivers/available, covering
 * every verification step of transport-009 (Assign or reassign driver):
 *
 *  1. Assigning a driver to an 'approved' request → 200, status 'scheduled',
 *     driver set (approved + driver = scheduled).
 *  2. Reassigning to another driver → 200 with the new driver.
 *  3. Switching to outside agency ({ outsideAgency: true, assignedDriverId: null })
 *     → outsideAgency true, assignedDriverId cleared.
 *  4. GET /api/staff/drivers/available → only drivers with isAvailable: true.
 *  5. Assigning a driver to an 'in_progress' request → 400.
 *
 * Also confirms case_manager assignment, that outsideAgency: true alone clears an
 * existing driver, that only available drivers are assignable, and that editing a
 * non-driver field of an in_progress request (leaving the driver unchanged) still
 * succeeds.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('Driver assignment — PUT /api/transports/:id (transport-009 integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let adminId: string;
  let daveId: string;
  let dianaId: string;
  let unavailableDriverId: string;
  let aliceId: string;
  let physicianTypeId: string;
  let adminToken: string;
  let caseManagerToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping transport assign integration tests — could not start in-memory MongoDB: ${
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

    const dave = await User.create({
      username: 'dave',
      passwordHash,
      role: 'driver',
      name: 'Dave Driver',
      facilityId: facility._id,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    daveId = dave.id;

    const diana = await User.create({
      username: 'diana',
      passwordHash,
      role: 'driver',
      name: 'Diana Driver',
      facilityId: facility._id,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    dianaId = diana.id;

    const unavailable = await User.create({
      username: 'ulla',
      passwordHash,
      role: 'driver',
      name: 'Ulla Unavailable',
      facilityId: facility._id,
      status: 'active',
      driverProfile: { isAvailable: false },
    });
    unavailableDriverId = unavailable.id;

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

    const physicianType = await TransportType.create({
      name: 'Physician Visit',
      facilityId: facility._id,
      status: 'active',
    });
    physicianTypeId = physicianType.id;

    adminToken = signAccessToken({ userId: admin.id, role: 'admin', facilityId });
    caseManagerToken = signAccessToken({
      userId: caseManager.id,
      role: 'case_manager',
      facilityId,
    });
  });

  it('assigns a driver to an approved request → 200, status scheduled (step 1)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: daveId });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('scheduled');
    expect(res.body.assignedDriverId).toBe(daveId);

    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('scheduled');
    expect(stored?.assignedDriverId?.toString()).toBe(daveId);
  });

  it('reassigns to another driver → 200 with the new driver (step 2)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('scheduled', {
      assignedDriverId: new mongoose.Types.ObjectId(daveId),
    });

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: dianaId });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('scheduled');
    expect(res.body.assignedDriverId).toBe(dianaId);
  });

  it('switches to outside agency, clearing the driver (step 3)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('scheduled', {
      assignedDriverId: new mongoose.Types.ObjectId(daveId),
    });

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ outsideAgency: true, assignedDriverId: null });

    expect(res.status).toBe(200);
    expect(res.body.outsideAgency).toBe(true);
    expect(res.body.assignedDriverId).toBeUndefined();

    const stored = await Transport.findById(id);
    expect(stored?.outsideAgency).toBe(true);
    expect(stored?.assignedDriverId).toBeUndefined();
  });

  it('clears an existing driver when outsideAgency is set true alone', async ({ skip }) => {
    if (!mongod) return skip();
    // Approved request with a driver already assigned; enabling outside agency
    // must clear the in-house driver server-side even without an explicit null.
    const id = await createTransportWithStatus('approved', {
      assignedDriverId: new mongoose.Types.ObjectId(daveId),
    });

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ outsideAgency: true });

    expect(res.status).toBe(200);
    expect(res.body.outsideAgency).toBe(true);
    expect(res.body.assignedDriverId).toBeUndefined();
    // Handing an approved request to an outside agency schedules it.
    expect(res.body.status).toBe('scheduled');
  });

  it('lists only available drivers for the dropdown (step 4)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/staff/drivers/available')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const ids = (res.body as Array<{ _id: string; driverProfile?: { isAvailable: boolean } }>).map(
      (d) => d._id,
    );
    expect(ids).toContain(daveId);
    expect(ids).toContain(dianaId);
    expect(ids).not.toContain(unavailableDriverId);
    for (const driver of res.body as Array<{ driverProfile?: { isAvailable: boolean } }>) {
      expect(driver.driverProfile?.isAvailable).toBe(true);
    }
  });

  it('refuses to assign a driver to an in_progress request → 400 (step 5)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('in_progress');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: daveId });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Cannot reassign a driver once transport is in progress' });
    // Untouched.
    const stored = await Transport.findById(id);
    expect(stored?.assignedDriverId).toBeUndefined();
    expect(stored?.status).toBe('in_progress');
  });

  it('refuses to reassign the driver of an in_progress request → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('in_progress', {
      assignedDriverId: new mongoose.Types.ObjectId(daveId),
    });

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: dianaId });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Cannot reassign a driver once transport is in progress' });
  });

  it('refuses to switch an in_progress request to outside agency → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('in_progress', {
      assignedDriverId: new mongoose.Types.ObjectId(daveId),
    });

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ outsideAgency: true });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Cannot reassign a driver once transport is in progress' });
  });

  it('still edits a non-driver field of an in_progress request (driver unchanged)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('in_progress', {
      assignedDriverId: new mongoose.Types.ObjectId(daveId),
    });

    // The edit form re-sends the current driver/outsideAgency unchanged alongside
    // the edited field — leaving the driver arrangement as-is must be allowed.
    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ notes: 'Running late', assignedDriverId: daveId, outsideAgency: false });

    expect(res.status).toBe(200);
    expect(res.body.notes).toBe('Running late');
    expect(res.body.assignedDriverId).toBe(daveId);
    expect(res.body.status).toBe('in_progress');
  });

  it('lets a case_manager assign a driver', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${caseManagerToken}`)
      .send({ assignedDriverId: dianaId });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('scheduled');
    expect(res.body.assignedDriverId).toBe(dianaId);
  });

  it('rejects assigning an unavailable driver → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: unavailableDriverId });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Assigned driver is not available' });
  });
});
