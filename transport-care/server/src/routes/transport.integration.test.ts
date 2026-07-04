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
import { signAccessToken } from '../utils/jwt';

/**
 * Exercises POST /api/transports end-to-end against an in-memory MongoDB, covering
 * every verification step of transport-001: an admin (and a case_manager) creates
 * an auto-approved transport (201, status 'scheduled', approvedBy = the creator),
 * medicalNeeds are echoed when sent and defaulted from the resident's profile when
 * omitted, an outside-agency request with no driver still succeeds, and the trip
 * date must be in the future. Also covers facility scoping, driver-availability
 * enforcement, and 403/401 access control.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('POST /api/transports (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let adminId: string;
  let caseManagerId: string;
  let residentId: string;
  let driverId: string;
  let transportTypeId: string;
  let adminToken: string;
  let caseManagerToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping transport integration tests — could not start in-memory MongoDB: ${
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
      username: 'admin',
      passwordHash,
      role: 'admin',
      name: 'Ada Admin',
      facilityId: facility._id,
      status: 'active',
    });
    adminId = admin.id;

    const caseManager = await User.create({
      username: 'casey',
      passwordHash,
      role: 'case_manager',
      name: 'Casey Case',
      facilityId: facility._id,
      status: 'active',
    });
    caseManagerId = caseManager.id;

    const resident = await User.create({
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
    residentId = resident.id;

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

    const transportType = await TransportType.create({
      name: 'Physician Visit',
      facilityId: facility._id,
      status: 'active',
    });
    transportTypeId = transportType.id;

    adminToken = signAccessToken({ userId: adminId, role: 'admin', facilityId });
    caseManagerToken = signAccessToken({
      userId: caseManagerId,
      role: 'case_manager',
      facilityId,
    });
  });

  /** A complete, valid transport payload. Tests clone and mutate this. */
  function validBody() {
    return {
      residentId,
      transportTypeId,
      date: '2026-07-10',
      time: '09:00',
      pickupLocation: 'Sunrise Care',
      dropoffLocation: 'Dr. Smith Office',
      returnNeeded: true,
      returnTime: '11:00',
      assignedDriverId: driverId,
      medicalNeeds: {
        wheelchair: true,
        oxygen: false,
        ambulatoryStatus: 'limited_mobility',
        specialInstructions: '',
      },
      notes: 'Annual checkup',
    };
  }

  it('creates an auto-approved scheduled transport for an admin (step 1)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(validBody());

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('scheduled');
    expect(res.body.approvedBy).toBe(adminId);
    expect(res.body.createdBy).toBe(adminId);
    expect(res.body.assignedDriverId).toBe(driverId);
    expect(res.body.residentId).toBe(residentId);
    expect(res.body.transportTypeId).toBe(transportTypeId);
    expect(res.body.facilityId).toBe(facilityId);
    expect(res.body.notes).toBe('Annual checkup');

    // Persisted.
    expect(await Transport.countDocuments({})).toBe(1);
  });

  it('creates a scheduled transport for a case_manager (step 2)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${caseManagerToken}`)
      .send(validBody());

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('scheduled');
    expect(res.body.approvedBy).toBe(caseManagerId);
  });

  it('echoes the medicalNeeds that were sent (step 3)', async (context) => {
    if (!mongod) return context.skip();

    const body = validBody();
    body.medicalNeeds = {
      wheelchair: true,
      oxygen: true,
      ambulatoryStatus: 'non_ambulatory',
      specialInstructions: 'Bring portable oxygen',
    };

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

    expect(res.status).toBe(201);
    expect(res.body.medicalNeeds).toEqual({
      wheelchair: true,
      oxygen: true,
      ambulatoryStatus: 'non_ambulatory',
      specialInstructions: 'Bring portable oxygen',
    });
  });

  it('defaults medicalNeeds from the resident profile when omitted (step 3)', async (context) => {
    if (!mongod) return context.skip();

    const body: Record<string, unknown> = validBody();
    delete body.medicalNeeds;

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

    expect(res.status).toBe(201);
    // Alice's profile: wheelchair true, oxygen false, limited_mobility.
    expect(res.body.medicalNeeds).toEqual({
      wheelchair: true,
      oxygen: false,
      ambulatoryStatus: 'limited_mobility',
      specialInstructions: '',
    });
  });

  it('creates a scheduled outside-agency transport with no driver (step 4)', async (context) => {
    if (!mongod) return context.skip();

    const body: Record<string, unknown> = validBody();
    delete body.assignedDriverId;
    body.outsideAgency = true;

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

    expect(res.status).toBe(201);
    expect(res.body.outsideAgency).toBe(true);
    expect(res.body.assignedDriverId).toBeUndefined();
    expect(res.body.status).toBe('scheduled');
    expect(res.body.approvedBy).toBe(adminId);
  });

  it('rejects a transport whose date is in the past (400)', async (context) => {
    if (!mongod) return context.skip();

    const body = validBody();
    body.date = '2020-01-01';

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/future/i);
    expect(await Transport.countDocuments({})).toBe(0);
  });

  it('returns 400 when a required field is missing', async (context) => {
    if (!mongod) return context.skip();

    const body: Record<string, unknown> = validBody();
    delete body.pickupLocation;

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

    expect(res.status).toBe(400);
    expect(await Transport.countDocuments({})).toBe(0);
  });

  it('returns 404 for a resident in another facility (no cross-facility leak)', async (context) => {
    if (!mongod) return context.skip();

    const otherFacility = await Facility.create({
      name: 'Other Home',
      address: '9 Other Rd',
      status: 'active',
    });
    const otherResident = await User.create({
      username: 'otheralice',
      passwordHash: await bcrypt.hash('Pass@123', 12),
      role: 'resident',
      name: 'Other Alice',
      facilityId: otherFacility._id,
      status: 'active',
      residentProfile: {
        dob: new Date('1945-03-15'),
        roomNumber: '9',
        admissionDate: new Date('2026-01-10'),
        medicalNeeds: { wheelchair: false, oxygen: false, ambulatoryStatus: 'ambulatory' },
        emergencyContact: { name: 'Kin', phone: '555-0000', relationship: 'Child' },
      },
    });

    const body = validBody();
    body.residentId = otherResident.id;

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

    expect(res.status).toBe(404);
    expect(await Transport.countDocuments({})).toBe(0);
  });

  it('returns 400 when the assigned driver is unavailable', async (context) => {
    if (!mongod) return context.skip();

    // Flip the driver to unavailable — it must not be assignable.
    await User.updateOne({ _id: driverId }, { $set: { 'driverProfile.isAvailable': false } });

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(validBody());

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/driver/i);
    expect(await Transport.countDocuments({})).toBe(0);
  });

  it('returns 404 for an inactive transport type', async (context) => {
    if (!mongod) return context.skip();

    await TransportType.updateOne({ _id: transportTypeId }, { $set: { status: 'inactive' } });

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(validBody());

    expect(res.status).toBe(404);
    expect(await Transport.countDocuments({})).toBe(0);
  });

  it('returns 403 for a resident (only admin/case_manager may create here)', async (context) => {
    if (!mongod) return context.skip();

    const residentToken = signAccessToken({ userId: residentId, role: 'resident', facilityId });

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${residentToken}`)
      .send(validBody());

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
    expect(await Transport.countDocuments({})).toBe(0);
  });

  it('returns 401 without an Authorization header', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app).post('/api/transports').send(validBody());

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });
});
