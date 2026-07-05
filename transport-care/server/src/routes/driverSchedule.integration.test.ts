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

/** Formats a Date as a local YYYY-MM-DD string (matches the stored trip date). */
function toDateString(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Exercises GET /api/transports/driver/my-schedule end-to-end against an in-memory
 * MongoDB, covering every verification step of driver-001 (Driver views today's
 * assigned transports):
 *
 *  1. The driver's two transports for today are returned (the tomorrow one and the
 *     other-driver / other-facility ones are excluded).
 *  2. Entries are sorted by time ascending (09:00 before 14:00).
 *  3. The resident name is populated.
 *  4. ?date=<tomorrow> returns the tomorrow transport.
 *  5. A non-driver (admin) is refused with 403.
 *
 * Also confirms facility scoping (no cross-facility leak), own-schedule scoping
 * (another driver's trips are invisible), auth enforcement, and no passwordHash leak.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('GET /api/transports/driver/my-schedule (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  const todayStr = toDateString(new Date());
  const tomorrowStr = toDateString(new Date(Date.now() + 24 * 60 * 60 * 1000));

  let facilityId: string;
  let daveId: string;
  let daveToken: string;
  let adminToken: string;
  let otherDriverToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping driver schedule integration tests — could not start in-memory MongoDB: ${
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

    // A second driver in the same facility — Dave must not see their trips.
    const nina = await User.create({
      username: 'nina',
      passwordHash,
      role: 'driver',
      name: 'Nina Driver',
      facilityId: facility._id,
      status: 'active',
      driverProfile: { isAvailable: true },
    });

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

    const physicianType = await TransportType.create({
      name: 'Physician Visit',
      facilityId: facility._id,
      status: 'active',
    });

    const needs = {
      wheelchair: false,
      oxygen: false,
      ambulatoryStatus: 'ambulatory' as const,
      specialInstructions: '',
    };

    const baseTrip = {
      facilityId: facility._id,
      residentId: alice._id,
      transportTypeId: physicianType._id,
      pickupLocation: 'Sunrise Care',
      dropoffLocation: 'Dr. Smith Office',
      returnNeeded: false,
      outsideAgency: false,
      medicalNeeds: needs,
      status: 'scheduled' as const,
      createdBy: admin._id,
      approvedBy: admin._id,
    };

    // Dave's two trips TODAY — created out of time order (14:00 before 09:00) so the
    // response's ascending sort is genuinely exercised.
    await Transport.create({ ...baseTrip, assignedDriverId: dave._id, date: todayStr, time: '14:00' });
    await Transport.create({ ...baseTrip, assignedDriverId: dave._id, date: todayStr, time: '09:00' });

    // Dave's trip TOMORROW — excluded from today's schedule.
    await Transport.create({
      ...baseTrip,
      assignedDriverId: dave._id,
      date: tomorrowStr,
      time: '10:00',
    });

    // Nina's trip today — Dave must not see it (own-schedule scoping).
    await Transport.create({ ...baseTrip, assignedDriverId: nina._id, date: todayStr, time: '08:00' });

    // A trip in ANOTHER facility assigned to a driver there — must never appear.
    const otherDriver = await User.create({
      username: 'otto',
      passwordHash,
      role: 'driver',
      name: 'Otto Other',
      facilityId: otherFacility._id,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    const otherResident = await User.create({
      username: 'olive',
      passwordHash,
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
    await Transport.create({
      facilityId: otherFacility._id,
      residentId: otherResident._id,
      transportTypeId: otherType._id,
      assignedDriverId: otherDriver._id,
      date: todayStr,
      time: '09:00',
      pickupLocation: 'Evergreen Lodge',
      dropoffLocation: 'Elsewhere',
      returnNeeded: false,
      outsideAgency: false,
      medicalNeeds: needs,
      status: 'scheduled',
      createdBy: admin._id,
      approvedBy: admin._id,
    });

    daveToken = signAccessToken({ userId: dave.id, role: 'driver', facilityId });
    adminToken = signAccessToken({ userId: admin.id, role: 'admin', facilityId });
    otherDriverToken = signAccessToken({
      userId: otherDriver.id,
      role: 'driver',
      facilityId: otherFacility.id,
    });
  });

  it('returns only the driver own transports for today (steps 1 & default date)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports/driver/my-schedule')
      .set('Authorization', `Bearer ${daveToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    // Only Dave's two today trips; tomorrow, Nina's, and the other-facility ones excluded.
    expect(res.body).toHaveLength(2);
    for (const entry of res.body) {
      expect(entry.date).toBe(todayStr);
      expect(entry.assignedDriverId).toBe(daveId);
    }
  });

  it('sorts entries by time ascending (step 2)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports/driver/my-schedule')
      .set('Authorization', `Bearer ${daveToken}`);

    expect(res.status).toBe(200);
    expect(res.body.map((t: { time: string }) => t.time)).toEqual(['09:00', '14:00']);
    expect(res.body[0].time).toBe('09:00');
  });

  it('populates the resident name (step 3)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports/driver/my-schedule')
      .set('Authorization', `Bearer ${daveToken}`);

    expect(res.status).toBe(200);
    expect(res.body[0].resident).toMatchObject({ name: 'Alice Resident' });
    expect(res.body[0].transportType).toMatchObject({ name: 'Physician Visit' });
  });

  it('returns the requested day when ?date= is supplied (step 4)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get(`/api/transports/driver/my-schedule?date=${tomorrowStr}`)
      .set('Authorization', `Bearer ${daveToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].date).toBe(tomorrowStr);
    expect(res.body[0].time).toBe('10:00');
  });

  it('returns 403 for a non-driver (admin) — driver-only endpoint (step 5)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports/driver/my-schedule')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('does not leak another driver in the same facility their schedule', async ({ skip }) => {
    if (!mongod) return skip();
    // Nina has one trip today (08:00); Dave's schedule must never include it.
    const res = await request(app)
      .get('/api/transports/driver/my-schedule')
      .set('Authorization', `Bearer ${daveToken}`);

    expect(res.status).toBe(200);
    expect(res.body.map((t: { time: string }) => t.time)).not.toContain('08:00');
  });

  it('scopes the schedule to the driver own facility (no cross-facility leak)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    // The other-facility driver sees only their own facility's trip, never Sunrise's.
    const res = await request(app)
      .get('/api/transports/driver/my-schedule')
      .set('Authorization', `Bearer ${otherDriverToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].facilityId).not.toBe(facilityId);
  });

  it('returns an empty array for a day with no assigned trips', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports/driver/my-schedule?date=2020-01-01')
      .set('Authorization', `Bearer ${daveToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('does not leak passwordHash in any entry', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports/driver/my-schedule')
      .set('Authorization', `Bearer ${daveToken}`);

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(JSON.stringify(res.body)).not.toContain('Pass@123');
  });

  it('returns 401 without an Authorization header', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app).get('/api/transports/driver/my-schedule');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });
});
