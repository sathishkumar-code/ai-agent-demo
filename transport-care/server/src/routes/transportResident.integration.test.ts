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
 * Exercises POST /api/transports for a resident caller end-to-end against an
 * in-memory MongoDB, covering every verification step of transport-002:
 *
 *  1. A resident creates a request → 201, status 'pending_approval',
 *     residentId is the resident's own id, assignedDriverId is null.
 *  2. A body residentId naming another user is ignored — the logged-in user's id
 *     is always used (cannot be overridden).
 *  3. A body assignedDriverId is stripped — the response driver is null and no
 *     driver is persisted.
 *
 * Also confirms the request carries no approver (a staff member approves later),
 * that medicalNeeds default from the resident's own profile, that outsideAgency is
 * ignored, and that facility scoping and future-date rules still apply.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('POST /api/transports as a resident (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let residentId: string;
  let otherResidentId: string;
  let driverId: string;
  let transportTypeId: string;
  let residentToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping resident transport integration tests — could not start in-memory MongoDB: ${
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

    const otherResident = await User.create({
      username: 'mabel',
      passwordHash,
      role: 'resident',
      name: 'Mabel Resident',
      facilityId: facility._id,
      status: 'active',
      residentProfile: {
        dob: new Date('1940-06-01'),
        roomNumber: '102',
        admissionDate: new Date('2026-02-01'),
        medicalNeeds: { wheelchair: false, oxygen: false, ambulatoryStatus: 'ambulatory' },
        emergencyContact: { name: 'Kin', phone: '555-0300', relationship: 'Daughter' },
      },
    });
    otherResidentId = otherResident.id;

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
      name: 'Bank Visit',
      facilityId: facility._id,
      status: 'active',
    });
    transportTypeId = transportType.id;

    residentToken = signAccessToken({ userId: residentId, role: 'resident', facilityId });
  });

  /** The resident's request body from the spec — note it omits residentId. */
  function residentBody() {
    return {
      transportTypeId,
      date: '2026-07-12',
      time: '14:00',
      pickupLocation: 'Sunrise Care',
      dropoffLocation: 'First National Bank',
      returnNeeded: true,
      returnTime: '15:30',
      notes: 'Monthly banking',
    };
  }

  it('creates a pending_approval request scoped to the resident, no driver (step 1)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${residentToken}`)
      .send(residentBody());

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending_approval');
    expect(res.body.residentId).toBe(residentId);
    // assignedDriverId is omitted from the response (jq renders the absent key as null).
    expect(res.body.assignedDriverId).toBeUndefined();
    expect(res.body.createdBy).toBe(residentId);
    // No approver — a staff member approves later (transport-005).
    expect(res.body.approvedBy).toBeUndefined();
    expect(res.body.outsideAgency).toBe(false);

    // medicalNeeds default from the resident's own profile.
    expect(res.body.medicalNeeds).toEqual({
      wheelchair: true,
      oxygen: false,
      ambulatoryStatus: 'limited_mobility',
      specialInstructions: '',
    });

    const stored = await Transport.findById(res.body._id);
    expect(stored?.status).toBe('pending_approval');
    expect(stored?.residentId.toString()).toBe(residentId);
    expect(stored?.approvedBy).toBeUndefined();
  });

  it('ignores a body residentId and uses the logged-in user id (step 2)', async (context) => {
    if (!mongod) return context.skip();

    const body: Record<string, unknown> = residentBody();
    // Attempt to book on behalf of another resident — must be ignored.
    body.residentId = otherResidentId;

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${residentToken}`)
      .send(body);

    expect(res.status).toBe(201);
    expect(res.body.residentId).toBe(residentId);
    expect(res.body.residentId).not.toBe(otherResidentId);

    const stored = await Transport.findById(res.body._id);
    expect(stored?.residentId.toString()).toBe(residentId);
  });

  it('ignores a body assignedDriverId and returns null (step 3)', async (context) => {
    if (!mongod) return context.skip();

    const body: Record<string, unknown> = residentBody();
    // Attempt to self-assign a driver — must be stripped.
    body.assignedDriverId = driverId;
    body.outsideAgency = true;

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${residentToken}`)
      .send(body);

    expect(res.status).toBe(201);
    expect(res.body.assignedDriverId).toBeUndefined();
    expect(res.body.outsideAgency).toBe(false);
    expect(res.body.status).toBe('pending_approval');

    const stored = await Transport.findById(res.body._id);
    expect(stored?.assignedDriverId).toBeUndefined();
  });

  it('still validates the transport date is in the future (400)', async (context) => {
    if (!mongod) return context.skip();

    const body = residentBody();
    body.date = '2020-01-01';

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${residentToken}`)
      .send(body);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/future/i);
    expect(await Transport.countDocuments({})).toBe(0);
  });

  it('returns 400 when a required field is missing', async (context) => {
    if (!mongod) return context.skip();

    const body: Record<string, unknown> = residentBody();
    delete body.pickupLocation;

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${residentToken}`)
      .send(body);

    expect(res.status).toBe(400);
    expect(await Transport.countDocuments({})).toBe(0);
  });

  it('returns 404 when the transport type is not in the resident facility', async (context) => {
    if (!mongod) return context.skip();

    const otherFacility = await Facility.create({
      name: 'Other Home',
      address: '9 Other Rd',
      status: 'active',
    });
    const otherType = await TransportType.create({
      name: 'Bank Visit',
      facilityId: otherFacility._id,
      status: 'active',
    });

    const body = residentBody();
    body.transportTypeId = otherType.id;

    const res = await request(app)
      .post('/api/transports')
      .set('Authorization', `Bearer ${residentToken}`)
      .send(body);

    expect(res.status).toBe(404);
    expect(await Transport.countDocuments({})).toBe(0);
  });
});
