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
 * Exercises GET /api/dashboard/resident end-to-end against an in-memory MongoDB,
 * covering every verification step of dash-002 (Resident dashboard):
 *
 *  1. Seed data: 2 upcoming transports and 12 total requests for the resident.
 *  2. upcomingTransports length === 2.
 *  3. recentRequests length === 10 (capped).
 *  4. Every returned transport belongs to the logged-in resident.
 *  5. An admin receives 403.
 *  6. (UI — covered by the ResidentDashboard component test.)
 *
 * Also confirms scoping to the resident's own id (no other-resident leak), facility
 * scoping (no cross-facility leak), super_admin refusal, auth enforcement, and that
 * passwordHash never leaks.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('GET /api/dashboard/resident (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let aliceId: string;
  let residentToken: string;
  let otherResidentToken: string;
  let adminToken: string;

  // Dates computed relative to "now" so the upcoming (>= today) filter is exercised
  // regardless of when the suite runs.
  const now = new Date();
  const today = dateString(now);
  function plusDays(n: number): string {
    const d = new Date(now);
    d.setDate(d.getDate() + n);
    return dateString(d);
  }
  const future3 = plusDays(3);
  const past1 = plusDays(-1);
  const past5 = plusDays(-5);
  const future5 = plusDays(5);

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping resident dashboard integration tests — could not start in-memory MongoDB: ${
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
        emergencyContact: { name: 'Kin', phone: '555-0200', relationship: 'Son' },
      },
    });
    aliceId = alice.id;
    const bob = await User.create({
      username: 'bob',
      passwordHash,
      role: 'resident',
      name: 'Bob Resident',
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

    // A distinct base time so createdAt can be spaced deterministically — the
    // recent list is sorted newest-first, so we control which requests survive the
    // 10-item cap.
    const base = new Date('2026-01-01T00:00:00.000Z').getTime();

    /** Builds a transport for Alice with the given date/status and an explicit createdAt rank. */
    function makeAlice(
      date: string,
      status: string,
      rank: number,
      withDriver = false,
    ): Record<string, unknown> {
      const stamp = new Date(base + rank * 60_000);
      return {
        facilityId: facility._id,
        residentId: alice._id,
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
        createdBy: alice._id,
        approvedBy: status === 'pending_approval' ? undefined : admin._id,
        createdAt: stamp,
        updatedAt: stamp,
      };
    }

    // Alice has 12 requests. Exactly 2 are "upcoming" (approved/scheduled, dated
    // today or later). The remaining 10 are excluded from the upcoming card either
    // by status (pending/cancelled/rejected/completed) or by a past date.
    // Ranks are ordered so the two upcoming trips are the most recently created,
    // which places them at the top of the newest-first recent list.
    const aliceDocs = [
      // 10 non-upcoming (older ranks 0-9).
      makeAlice(past1, 'approved', 0), // upcoming status but past date → excluded
      makeAlice(past1, 'scheduled', 1, true), // upcoming status but past date → excluded
      makeAlice(future5, 'pending_approval', 2), // future but not approved/scheduled → excluded
      makeAlice(future5, 'pending_approval', 3),
      makeAlice(past5, 'completed', 4, true),
      makeAlice(past5, 'completed', 5, true),
      makeAlice(past5, 'completed', 6, true),
      makeAlice(past1, 'cancelled', 7),
      makeAlice(past1, 'rejected', 8),
      makeAlice(past5, 'completed', 9, true),
      // 2 upcoming (newest ranks 10-11).
      makeAlice(today, 'scheduled', 10, true),
      makeAlice(future3, 'approved', 11),
    ];
    // Inserted via the raw driver so the explicit createdAt stamps are preserved
    // (Mongoose's insertMany would overwrite them). This lets the newest-first
    // ordering of the recent list be asserted deterministically.
    await Transport.collection.insertMany(
      aliceDocs as unknown as Parameters<typeof Transport.collection.insertMany>[0],
    );

    // Bob (same facility, different resident) has his own upcoming trip that must
    // never appear in Alice's dashboard.
    await Transport.insertMany(
      [
        {
          facilityId: facility._id,
          residentId: bob._id,
          transportTypeId: transportType._id,
          date: today,
          time: '08:00',
          pickupLocation: 'Sunrise Care',
          dropoffLocation: 'Clinic',
          returnNeeded: false,
          outsideAgency: false,
          medicalNeeds: needs,
          status: 'scheduled',
          createdBy: bob._id,
          approvedBy: admin._id,
        },
      ],
    );

    // Another facility's resident with an upcoming trip — must never leak.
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
        date: today,
        time: '09:00',
        pickupLocation: 'Evergreen',
        dropoffLocation: 'Elsewhere',
        returnNeeded: false,
        outsideAgency: false,
        medicalNeeds: needs,
        status: 'scheduled',
        createdBy: otherResident._id,
        approvedBy: otherResident._id,
      },
    ]);

    residentToken = signAccessToken({ userId: alice.id, role: 'resident', facilityId });
    otherResidentToken = signAccessToken({
      userId: bob.id,
      role: 'resident',
      facilityId,
    });
    adminToken = signAccessToken({ userId: admin.id, role: 'admin', facilityId });
  });

  it('returns exactly the 2 upcoming approved/scheduled trips, soonest first (steps 1-2)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/resident')
      .set('Authorization', `Bearer ${residentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.upcomingTransports).toHaveLength(2);
    for (const entry of res.body.upcomingTransports) {
      expect(['approved', 'scheduled']).toContain(entry.status);
      expect(entry.date >= today).toBe(true);
      expect(entry.residentId).toBe(aliceId);
    }
    // Sorted by date ascending: today's scheduled trip before the +3 approved trip.
    const dates = res.body.upcomingTransports.map((t: { date: string }) => t.date);
    expect(dates).toEqual([today, future3]);
  });

  it('caps recentRequests at the 10 newest requests (step 3)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/resident')
      .set('Authorization', `Bearer ${residentToken}`);

    expect(res.status).toBe(200);
    // 12 total requests exist for Alice; the list is capped at 10.
    expect(res.body.recentRequests).toHaveLength(10);
    // Newest-first: the most recently created request (the +3 approved trip) leads.
    expect(res.body.recentRequests[0].date).toBe(future3);
  });

  it('scopes every returned transport to the logged-in resident (step 4)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/resident')
      .set('Authorization', `Bearer ${residentToken}`);

    expect(res.status).toBe(200);
    const entries = [...res.body.upcomingTransports, ...res.body.recentRequests];
    for (const entry of entries) {
      expect(entry.residentId).toBe(aliceId);
      expect(entry.facilityId).toBe(facilityId);
    }
  });

  it('does not leak another resident in the same facility', async ({ skip }) => {
    if (!mongod) return skip();
    // Bob only has the one scheduled trip → his upcoming list is exactly 1, and it
    // is not any of Alice's.
    const res = await request(app)
      .get('/api/dashboard/resident')
      .set('Authorization', `Bearer ${otherResidentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.upcomingTransports).toHaveLength(1);
    expect(res.body.recentRequests).toHaveLength(1);
    expect(res.body.recentRequests[0].resident.name).toBe('Bob Resident');
  });

  it('returns 403 for an admin (resident-only route) (step 5)', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/resident')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 403 for a super_admin (no facility scope)', async ({ skip }) => {
    if (!mongod) return skip();
    const token = signAccessToken({ userId: facilityId, role: 'super_admin', facilityId: null });
    const res = await request(app)
      .get('/api/dashboard/resident')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app).get('/api/dashboard/resident');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('never leaks passwordHash in the response', async ({ skip }) => {
    if (!mongod) return skip();
    const res = await request(app)
      .get('/api/dashboard/resident')
      .set('Authorization', `Bearer ${residentToken}`);

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });
});
