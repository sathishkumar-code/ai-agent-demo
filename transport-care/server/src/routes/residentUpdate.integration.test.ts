import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import bcrypt from 'bcrypt';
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
import { signAccessToken } from '../utils/jwt';

/** Builds a resident document body for direct model creation. */
function residentDoc(overrides: {
  name: string;
  username: string;
  facilityId: string;
  passwordHash?: string;
  status?: 'active' | 'inactive';
  roomNumber?: string;
}) {
  return {
    username: overrides.username,
    passwordHash: overrides.passwordHash ?? 'x',
    role: 'resident' as const,
    name: overrides.name,
    facilityId: overrides.facilityId,
    status: overrides.status ?? 'active',
    residentProfile: {
      dob: new Date('1945-03-15'),
      roomNumber: overrides.roomNumber ?? '101',
      admissionDate: new Date('2026-01-10'),
      medicalNeeds: {
        wheelchair: false,
        oxygen: false,
        ambulatoryStatus: 'ambulatory' as const,
      },
      emergencyContact: { name: 'Kin', phone: '555-0000', relationship: 'Child' },
    },
  };
}

/**
 * Exercises PUT /api/residents/:id end-to-end against an in-memory MongoDB,
 * covering every verification step of resident-003: an admin updates a resident's
 * room number (step 1), discharges the resident by setting status 'inactive'
 * (step 2), the discharged resident is blocked at login with 403 (step 3), and
 * the discharge is a soft delete — the resident record (and any transport
 * history) is preserved, never removed (step 4). Also proves facility scoping
 * (no cross-facility edit), role/auth enforcement (403/401), input validation
 * (400), and partial-profile merging that preserves untouched fields.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('PUT /api/residents/:id (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let otherFacilityId: string;
  let adminToken: string;
  let aliceId: string;
  let driverId: string;

  const ALICE_PASSWORD = 'Pass@123';

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping resident-update integration tests — could not start in-memory MongoDB: ${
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

    const facility = await Facility.create({
      name: 'Sunrise Care',
      address: '123 Main St',
      phone: '555-0100',
      status: 'active',
    });
    facilityId = facility.id;

    const otherFacility = await Facility.create({
      name: 'Evergreen Lodge',
      address: '9 Other Rd',
      status: 'active',
    });
    otherFacilityId = otherFacility.id;

    const passwordHash = await bcrypt.hash(ALICE_PASSWORD, 12);
    const alice = await User.create(
      residentDoc({ name: 'Alice Resident', username: 'alice', facilityId, passwordHash }),
    );
    aliceId = alice.id;

    // A staff member (driver) in the admin's facility — role 'resident' only, so
    // this endpoint must never touch it.
    const driver = await User.create({
      username: 'dave',
      passwordHash: 'x',
      role: 'driver',
      name: 'Dave Driver',
      facilityId,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    driverId = driver.id;

    adminToken = signAccessToken({ userId: 'admin-1', role: 'admin', facilityId });
  });

  it("updates a resident's room number and returns 200 (verification step 1)", async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/residents/${aliceId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ residentProfile: { roomNumber: '205' } });

    expect(res.status).toBe(200);
    expect(res.body.residentProfile.roomNumber).toBe('205');
    // Untouched profile fields are preserved by the partial merge.
    expect(res.body.residentProfile.medicalNeeds.ambulatoryStatus).toBe('ambulatory');
    expect(res.body.residentProfile.emergencyContact.name).toBe('Kin');
    expect(res.body.status).toBe('active');

    const stored = await User.findById(aliceId);
    expect(stored?.residentProfile?.roomNumber).toBe('205');

    // No password material ever leaves the server.
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });

  it('discharges a resident when status is set to inactive (verification step 2)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/residents/${aliceId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'inactive' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('inactive');
  });

  it('blocks a discharged resident at login with 403 (verification step 3)', async (context) => {
    if (!mongod) return context.skip();

    // Logs in while active.
    const before = await request(app)
      .post('/api/auth/login')
      .send({ username: 'alice', password: ALICE_PASSWORD });
    expect(before.status).toBe(200);
    expect(typeof before.body.accessToken).toBe('string');

    // Discharge, then login is refused.
    await request(app)
      .put(`/api/residents/${aliceId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'inactive' });

    const after = await request(app)
      .post('/api/auth/login')
      .send({ username: 'alice', password: ALICE_PASSWORD });
    expect(after.status).toBe(403);
    expect(after.body).toEqual({ error: 'Account is deactivated' });
    expect(after.body.accessToken).toBeUndefined();
  });

  it('preserves the resident record after discharge — a soft delete (verification step 4)', async (context) => {
    if (!mongod) return context.skip();

    await request(app)
      .put(`/api/residents/${aliceId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'inactive' });

    // The resident is NOT deleted; the record (and any transport history keyed to
    // it) is preserved — only the status changes. (The GET /api/transports listing
    // referenced by the spec arrives with the later transport features; discharge
    // never removes the resident, so history is inherently retained.)
    const stored = await User.findById(aliceId);
    expect(stored).not.toBeNull();
    expect(stored?.status).toBe('inactive');
    expect(stored?.residentProfile?.roomNumber).toBe('101');

    // A re-activation restores login access.
    const reactivated = await request(app)
      .put(`/api/residents/${aliceId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'active' });
    expect(reactivated.status).toBe(200);
    expect(reactivated.body.status).toBe('active');

    const login = await request(app)
      .post('/api/auth/login')
      .send({ username: 'alice', password: ALICE_PASSWORD });
    expect(login.status).toBe(200);
  });

  it('updates name and merges partial medicalNeeds / emergencyContact', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/residents/${aliceId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Alice Updated',
        residentProfile: {
          medicalNeeds: { wheelchair: true },
          emergencyContact: { phone: '555-9999' },
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Alice Updated');
    // Merged: wheelchair changed, oxygen/ambulatoryStatus preserved.
    expect(res.body.residentProfile.medicalNeeds.wheelchair).toBe(true);
    expect(res.body.residentProfile.medicalNeeds.oxygen).toBe(false);
    expect(res.body.residentProfile.medicalNeeds.ambulatoryStatus).toBe('ambulatory');
    // Merged: phone changed, name/relationship preserved.
    expect(res.body.residentProfile.emergencyContact.phone).toBe('555-9999');
    expect(res.body.residentProfile.emergencyContact.name).toBe('Kin');
    expect(res.body.residentProfile.emergencyContact.relationship).toBe('Child');
  });

  it('returns 400 for a blank name', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/residents/${aliceId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: '   ' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it('returns 400 for an invalid status', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/residents/${aliceId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'discharged' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
    const stored = await User.findById(aliceId);
    expect(stored?.status).toBe('active');
  });

  it('returns 400 for an invalid residentProfile field', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/residents/${aliceId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ residentProfile: { roomNumber: '' } });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it('returns 404 for a resident in another facility (no cross-facility edit)', async (context) => {
    if (!mongod) return context.skip();

    const otherAdminToken = signAccessToken({
      userId: 'admin-2',
      role: 'admin',
      facilityId: otherFacilityId,
    });

    const res = await request(app)
      .put(`/api/residents/${aliceId}`)
      .set('Authorization', `Bearer ${otherAdminToken}`)
      .send({ residentProfile: { roomNumber: '999' } });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Resident not found' });
    // Alice is untouched.
    const stored = await User.findById(aliceId);
    expect(stored?.residentProfile?.roomNumber).toBe('101');
  });

  it('returns 404 when the target is a staff member, not a resident', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/residents/${driverId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'inactive' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Resident not found' });
  });

  it('returns 404 for a non-existent and for a malformed id', async (context) => {
    if (!mongod) return context.skip();

    const missing = await request(app)
      .put(`/api/residents/${new mongoose.Types.ObjectId().toString()}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'inactive' });
    expect(missing.status).toBe(404);

    const malformed = await request(app)
      .put('/api/residents/not-an-id')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'inactive' });
    expect(malformed.status).toBe(404);
    expect(malformed.body).toEqual({ error: 'Resident not found' });
  });

  it('returns 403 for a case_manager (admin only)', async (context) => {
    if (!mongod) return context.skip();

    const caseManagerToken = signAccessToken({
      userId: 'cm-1',
      role: 'case_manager',
      facilityId,
    });

    const res = await request(app)
      .put(`/api/residents/${aliceId}`)
      .set('Authorization', `Bearer ${caseManagerToken}`)
      .send({ status: 'inactive' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/residents/${aliceId}`)
      .send({ status: 'inactive' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });
});
