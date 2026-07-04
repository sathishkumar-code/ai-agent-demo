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
 * Exercises GET /api/transports end-to-end against an in-memory MongoDB, covering
 * every verification step of transport-003 (View transport request list,
 * role-scoped):
 *
 *  1. Admin sees the total count for their facility.
 *  2. A resident sees only their own requests (residentId always their own id).
 *  3. ?status= filters to that status.
 *  4. ?fromDate=&toDate= filters to an inclusive date range.
 *  5. Each entry has populated resident.name, transportType.name and
 *     assignedDriver.name (or null).
 *
 * Also confirms facility scoping (no cross-facility leak) and role protection.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('GET /api/transports (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let aliceId: string;
  let mabelId: string;
  let adminToken: string;
  let caseManagerToken: string;
  let aliceToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping transport list integration tests — could not start in-memory MongoDB: ${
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

    const caseManager = await User.create({
      username: 'cara',
      passwordHash,
      role: 'case_manager',
      name: 'Cara Case',
      facilityId: facility._id,
      status: 'active',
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
    aliceId = alice.id;

    const mabel = await User.create({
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
    mabelId = mabel.id;

    const driver = await User.create({
      username: 'dave',
      passwordHash,
      role: 'driver',
      name: 'Dave Driver',
      facilityId: facility._id,
      status: 'active',
      driverProfile: { isAvailable: true },
    });

    const physicianType = await TransportType.create({
      name: 'Physician Visit',
      facilityId: facility._id,
      status: 'active',
    });

    const bankType = await TransportType.create({
      name: 'Bank Visit',
      facilityId: facility._id,
      status: 'active',
    });

    const needs = {
      wheelchair: false,
      oxygen: false,
      ambulatoryStatus: 'ambulatory' as const,
      specialInstructions: '',
    };

    // Alice: a scheduled physician visit with a driver on 2026-07-10.
    await Transport.create({
      facilityId: facility._id,
      residentId: alice._id,
      transportTypeId: physicianType._id,
      date: '2026-07-10',
      time: '09:00',
      pickupLocation: 'Sunrise Care',
      dropoffLocation: 'Dr. Smith Office',
      returnNeeded: true,
      returnTime: '11:00',
      assignedDriverId: driver._id,
      outsideAgency: false,
      medicalNeeds: needs,
      status: 'scheduled',
      createdBy: admin._id,
      approvedBy: admin._id,
    });

    // Alice: a pending bank visit with no driver on 2026-07-12.
    await Transport.create({
      facilityId: facility._id,
      residentId: alice._id,
      transportTypeId: bankType._id,
      date: '2026-07-12',
      time: '14:00',
      pickupLocation: 'Sunrise Care',
      dropoffLocation: 'First National Bank',
      returnNeeded: false,
      outsideAgency: false,
      medicalNeeds: needs,
      status: 'pending_approval',
      createdBy: alice._id,
    });

    // Mabel: a scheduled physician visit far in the future (2026-08-01).
    await Transport.create({
      facilityId: facility._id,
      residentId: mabel._id,
      transportTypeId: physicianType._id,
      date: '2026-08-01',
      time: '10:00',
      pickupLocation: 'Sunrise Care',
      dropoffLocation: 'Dr. Jones Clinic',
      returnNeeded: false,
      assignedDriverId: driver._id,
      outsideAgency: false,
      medicalNeeds: needs,
      status: 'scheduled',
      createdBy: admin._id,
      approvedBy: admin._id,
    });

    // A transport in ANOTHER facility — must never appear in this facility's list.
    const otherAdmin = await User.create({
      username: 'otto',
      passwordHash,
      role: 'admin',
      name: 'Otto Other',
      facilityId: otherFacility._id,
      status: 'active',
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
      date: '2026-07-11',
      time: '09:00',
      pickupLocation: 'Evergreen Lodge',
      dropoffLocation: 'Elsewhere',
      returnNeeded: false,
      outsideAgency: false,
      medicalNeeds: needs,
      status: 'pending_approval',
      createdBy: otherAdmin._id,
    });

    adminToken = signAccessToken({ userId: admin.id, role: 'admin', facilityId });
    caseManagerToken = signAccessToken({
      userId: caseManager.id,
      role: 'case_manager',
      facilityId,
    });
    aliceToken = signAccessToken({ userId: alice.id, role: 'resident', facilityId });
  });

  it('returns every request in the facility for an admin (step 1)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    // Three in this facility (2 Alice + 1 Mabel); the other-facility one is excluded.
    expect(res.body).toHaveLength(3);
    const facilityIds = new Set(res.body.map((t: { facilityId: string }) => t.facilityId));
    expect(facilityIds).toEqual(new Set([facilityId]));
  });

  it('lets a case_manager see the whole facility list too', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports')
      .set('Authorization', `Bearer ${caseManagerToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(3);
  });

  it('returns only the resident own requests for a resident (step 2)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports')
      .set('Authorization', `Bearer ${aliceToken}`);

    expect(res.status).toBe(200);
    // Alice has two requests; Mabel's is not visible to Alice.
    expect(res.body).toHaveLength(2);
    const residentIds = res.body.map((t: { residentId: string }) => t.residentId);
    expect(new Set(residentIds)).toEqual(new Set([aliceId]));
    expect(residentIds).not.toContain(mabelId);
  });

  it('filters by status (step 3)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports?status=pending_approval')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    const statuses = res.body.map((t: { status: string }) => t.status);
    expect(statuses.every((s: string) => s === 'pending_approval')).toBe(true);
  });

  it('returns an empty array for an unknown status', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports?status=not_a_status')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('filters by an inclusive date range (step 4)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports?fromDate=2026-07-10&toDate=2026-07-12')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    // Alice's 07-10 and 07-12 fall in range; Mabel's 08-01 does not.
    expect(res.body).toHaveLength(2);
    const dates = res.body.map((t: { date: string }) => t.date).sort();
    expect(dates).toEqual(['2026-07-10', '2026-07-12']);
  });

  it('populates resident, transport type and driver names (step 5)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports?status=scheduled')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    for (const entry of res.body) {
      expect(entry.resident).toMatchObject({ name: expect.any(String) });
      expect(entry.transportType).toMatchObject({ name: expect.any(String) });
      // Every scheduled request here has a driver assigned.
      expect(entry.assignedDriver).toMatchObject({ name: 'Dave Driver' });
      // The scalar ids are retained alongside the populated objects.
      expect(typeof entry.residentId).toBe('string');
      expect(entry.resident._id).toBe(entry.residentId);
    }
  });

  it('returns assignedDriver: null when no driver is assigned', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports?status=pending_approval')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].assignedDriver).toBeNull();
    expect(res.body[0].assignedDriverId).toBeUndefined();
  });

  it('does not leak passwordHash in any entry', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/transports')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(JSON.stringify(res.body)).not.toContain('Pass@123');
  });

  it('returns 403 for a super_admin (no facility scope)', async ({ skip }) => {
    if (!mongod) return skip();
    const token = signAccessToken({ userId: aliceId, role: 'super_admin', facilityId: null });
    const res = await request(app).get('/api/transports').set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app).get('/api/transports');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });
});
