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

/** Zero-pads a number to 2 digits. */
function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Formats a Date as a local YYYY-MM-DD string (how transports store their date). */
function dateString(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Exercises GET /api/dashboard/overview end-to-end against an in-memory MongoDB,
 * covering every verification step of dash-001 (Admin and case manager dashboard):
 *
 *  1. Seed data: 2 pending, 3 scheduled today, 2 upcoming this week, 5 completed
 *     this month, 1 cancelled.
 *  2. pendingApprovals === 2.
 *  3. todayTransports length === 3.
 *  4. monthStats.completed === 5.
 *  5. A case_manager receives the same dashboard data.
 *  6. A resident receives 403.
 *
 * Also confirms facility scoping (no cross-facility leak), super_admin refusal,
 * auth enforcement, and that passwordHash never leaks.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('GET /api/dashboard/overview (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let adminToken: string;
  let caseManagerToken: string;
  let residentToken: string;

  // Dates computed relative to "now" so the today/week/month filters are exercised
  // regardless of when the suite runs.
  const now = new Date();
  const today = dateString(now);
  function plusDays(n: number): string {
    const d = new Date(now);
    d.setDate(d.getDate() + n);
    return dateString(d);
  }
  const week1 = plusDays(2);
  const week2 = plusDays(3);
  const futureDate = plusDays(10);
  const monthPrefix = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  // An in-current-month date that is guaranteed not to be today, so month-scoped
  // completed/cancelled trips never fall into the "today" bucket.
  const monthDate = `${monthPrefix}-${now.getDate() >= 2 ? '01' : '02'}`;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping dashboard integration tests — could not start in-memory MongoDB: ${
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
        medicalNeeds: { wheelchair: false, oxygen: false, ambulatoryStatus: 'ambulatory' },
        emergencyContact: { name: 'Kin', phone: '555-0200', relationship: 'Son' },
      },
    });
    const driver = await User.create({
      username: 'dave',
      passwordHash,
      role: 'driver',
      name: 'Dave Driver',
      facilityId: facility._id,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    const transportType = await TransportType.create({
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

    /** Builds a transport for facility A with the given date/status. */
    function makeTransport(date: string, status: string, withDriver = false) {
      return {
        facilityId: facility._id,
        residentId: resident._id,
        transportTypeId: transportType._id,
        date,
        time: '09:00',
        pickupLocation: 'Sunrise Care',
        dropoffLocation: 'Dr. Smith Office',
        returnNeeded: false,
        assignedDriverId: withDriver ? driver._id : undefined,
        outsideAgency: false,
        medicalNeeds: needs,
        status,
        createdBy: admin._id,
        approvedBy: status === 'pending_approval' ? undefined : admin._id,
      };
    }

    const docs: ReturnType<typeof makeTransport>[] = [];
    // 2 pending approvals (dated in the future so they never fall into "today").
    docs.push(makeTransport(futureDate, 'pending_approval'));
    docs.push(makeTransport(futureDate, 'pending_approval'));
    // 3 scheduled for today (with a driver assigned).
    docs.push(makeTransport(today, 'scheduled', true));
    docs.push(makeTransport(today, 'scheduled', true));
    docs.push(makeTransport(today, 'scheduled', true));
    // 2 upcoming this week (after today, within the next 7 days).
    docs.push(makeTransport(week1, 'scheduled', true));
    docs.push(makeTransport(week2, 'approved'));
    // 5 completed this month, 1 cancelled this month.
    for (let i = 0; i < 5; i += 1) {
      docs.push(makeTransport(monthDate, 'completed', true));
    }
    docs.push(makeTransport(monthDate, 'cancelled'));
    await Transport.insertMany(docs);

    // Another facility with trips that must never leak into facility A's dashboard:
    // a pending, a scheduled-today, and a completed-this-month request.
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
    await Transport.insertMany([
      {
        facilityId: otherFacility._id,
        residentId: otherResident._id,
        transportTypeId: otherType._id,
        date: futureDate,
        time: '09:00',
        pickupLocation: 'Evergreen',
        dropoffLocation: 'Elsewhere',
        returnNeeded: false,
        outsideAgency: false,
        medicalNeeds: needs,
        status: 'pending_approval',
        createdBy: otherAdmin._id,
      },
      {
        facilityId: otherFacility._id,
        residentId: otherResident._id,
        transportTypeId: otherType._id,
        date: today,
        time: '10:00',
        pickupLocation: 'Evergreen',
        dropoffLocation: 'Elsewhere',
        returnNeeded: false,
        outsideAgency: false,
        medicalNeeds: needs,
        status: 'scheduled',
        createdBy: otherAdmin._id,
        approvedBy: otherAdmin._id,
      },
      {
        facilityId: otherFacility._id,
        residentId: otherResident._id,
        transportTypeId: otherType._id,
        date: monthDate,
        time: '11:00',
        pickupLocation: 'Evergreen',
        dropoffLocation: 'Elsewhere',
        returnNeeded: false,
        outsideAgency: false,
        medicalNeeds: needs,
        status: 'completed',
        createdBy: otherAdmin._id,
        approvedBy: otherAdmin._id,
      },
    ]);

    adminToken = signAccessToken({ userId: admin.id, role: 'admin', facilityId });
    caseManagerToken = signAccessToken({
      userId: caseManager.id,
      role: 'case_manager',
      facilityId,
    });
    residentToken = signAccessToken({ userId: resident.id, role: 'resident', facilityId });
  });

  it('returns the facility pending-approval count (step 2)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/overview')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    // 2 in this facility; the other facility's pending request is excluded.
    expect(res.body.pendingApprovals).toBe(2);
  });

  it("returns today's schedule, scoped to today and this facility (step 3)", async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/overview')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    // 3 scheduled for today; the other facility's today trip is excluded.
    expect(res.body.todayTransports).toHaveLength(3);
    for (const entry of res.body.todayTransports) {
      expect(entry.date).toBe(today);
      expect(entry.facilityId).toBe(facilityId);
      expect(['cancelled', 'rejected']).not.toContain(entry.status);
      // Populated references are present.
      expect(entry.resident).toMatchObject({ name: expect.any(String) });
      expect(entry.transportType).toMatchObject({ name: expect.any(String) });
      expect(entry.assignedDriver).toMatchObject({ name: 'Dave Driver' });
    }
  });

  it("returns this week's upcoming trips (after today, within 7 days)", async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/overview')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const dates = res.body.weekTransports.map((t: { date: string }) => t.date);
    expect(dates).toContain(week1);
    expect(dates).toContain(week2);
    for (const entry of res.body.weekTransports) {
      expect(entry.date > today).toBe(true);
      expect(['cancelled', 'rejected']).not.toContain(entry.status);
    }
  });

  it('groups this month by status for monthStats (step 4)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/overview')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    // 5 completed and 1 cancelled this month; the other facility's completed
    // trip is excluded.
    expect(res.body.monthStats.completed).toBe(5);
    expect(res.body.monthStats.cancelled).toBe(1);
    expect(typeof res.body.monthStats.scheduled).toBe('number');
  });

  it('returns the same dashboard data for a case_manager (step 5)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/overview')
      .set('Authorization', `Bearer ${caseManagerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.pendingApprovals).toBe(2);
    expect(res.body.todayTransports).toHaveLength(3);
    expect(res.body.monthStats.completed).toBe(5);
  });

  it('returns 403 for a resident (step 6)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/overview')
      .set('Authorization', `Bearer ${residentToken}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 403 for a super_admin (no facility scope)', async ({ skip }) => {
    if (!mongod) return skip();
    const token = signAccessToken({ userId: facilityId, role: 'super_admin', facilityId: null });
    const res = await request(app)
      .get('/api/dashboard/overview')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app).get('/api/dashboard/overview');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('does not leak passwordHash anywhere in the payload', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/overview')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(JSON.stringify(res.body)).not.toContain('Pass@123');
  });
});
