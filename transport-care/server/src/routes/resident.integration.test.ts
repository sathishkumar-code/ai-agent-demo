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
import { signAccessToken } from '../utils/jwt';

/** A complete, valid resident payload. Tests clone and mutate this. */
function validResidentBody() {
  return {
    name: 'Alice Resident',
    username: 'alice',
    password: 'Pass@123',
    residentProfile: {
      dob: '1945-03-15',
      roomNumber: '101',
      admissionDate: '2026-01-10',
      medicalNeeds: {
        wheelchair: true,
        oxygen: false,
        ambulatoryStatus: 'limited_mobility',
      },
      emergencyContact: {
        name: 'Bob Family',
        phone: '555-0200',
        relationship: 'Son',
      },
    },
  };
}

/**
 * Exercises POST /api/residents end-to-end against an in-memory MongoDB, covering
 * every verification step of resident-001: an admin creates a resident (201,
 * role 'resident', scoped to the admin's facility, full residentProfile echoed),
 * the resident can log in and reports role 'resident' with the matching facility,
 * a missing required field is rejected with 400, and no password material leaks.
 * Also covers 409 duplicate / 403 non-admin / 401 unauthenticated.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('POST /api/residents (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let adminToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping resident integration tests — could not start in-memory MongoDB: ${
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

    // A real, active facility so that facility-scoped logins are not blocked
    // (facility-003 gates login on the facility being active).
    const facility = await Facility.create({
      name: 'Sunrise Care',
      address: '123 Main St',
      phone: '555-0100',
      status: 'active',
    });
    facilityId = facility.id;

    // The acting admin's token carries their facility — new residents inherit it.
    adminToken = signAccessToken({ userId: 'admin-1', role: 'admin', facilityId });
  });

  it('creates a resident (201) with role resident, facility scope, and full profile', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/residents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(validResidentBody());

    expect(res.status).toBe(201);
    expect(res.body._id).toBeTruthy();
    expect(res.body.name).toBe('Alice Resident');
    expect(res.body.username).toBe('alice');
    // Server assigns the role and default status; the client never sends them.
    expect(res.body.role).toBe('resident');
    expect(res.body.status).toBe('active');
    // Scoped to the admin's facility (verification step 3).
    expect(res.body.facilityId).toBe(facilityId);

    // Full residentProfile echoed back (verification step 1).
    expect(res.body.residentProfile.roomNumber).toBe('101');
    expect(new Date(res.body.residentProfile.dob).toISOString()).toBe(
      new Date('1945-03-15').toISOString(),
    );
    expect(new Date(res.body.residentProfile.admissionDate).toISOString()).toBe(
      new Date('2026-01-10').toISOString(),
    );
    expect(res.body.residentProfile.medicalNeeds).toEqual({
      wheelchair: true,
      oxygen: false,
      ambulatoryStatus: 'limited_mobility',
    });
    expect(res.body.residentProfile.emergencyContact).toEqual({
      name: 'Bob Family',
      phone: '555-0200',
      relationship: 'Son',
    });

    // No password material leaks in the response.
    expect(res.body.password).toBeUndefined();
    expect(res.body.passwordHash).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('Pass@123');

    // The stored user holds only a bcrypt hash, never the plaintext.
    const stored = await User.findOne({ username: 'alice' });
    expect(stored).not.toBeNull();
    expect(stored?.role).toBe('resident');
    expect(stored?.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(await bcrypt.compare('Pass@123', stored?.passwordHash ?? '')).toBe(true);
    expect(stored?.facilityId?.toString()).toBe(facilityId);
  });

  it('lets the new resident log in and reports role resident with the facility id', async (context) => {
    if (!mongod) return context.skip();

    await request(app)
      .post('/api/residents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(validResidentBody());

    // Verification step 2 + 3.
    const login = await request(app)
      .post('/api/auth/login')
      .send({ username: 'alice', password: 'Pass@123' });

    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe('resident');
    expect(login.body.user.facilityId).toBe(facilityId);
    expect(typeof login.body.accessToken).toBe('string');
  });

  it('returns 400 when a top-level required field is missing', async (context) => {
    if (!mongod) return context.skip();

    const body: Partial<ReturnType<typeof validResidentBody>> = validResidentBody();
    // Verification step 4: omit the password.
    delete body.password;

    const res = await request(app)
      .post('/api/residents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
    expect(await User.countDocuments({ username: 'alice' })).toBe(0);
  });

  it('returns 400 when residentProfile is missing entirely', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/residents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Alice Resident', username: 'alice', password: 'Pass@123' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
    expect(await User.countDocuments({ username: 'alice' })).toBe(0);
  });

  it('returns 400 for an invalid ambulatoryStatus', async (context) => {
    if (!mongod) return context.skip();

    const body = validResidentBody();
    body.residentProfile.medicalNeeds.ambulatoryStatus = 'flying' as never;

    const res = await request(app)
      .post('/api/residents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

    expect(res.status).toBe(400);
    expect(await User.countDocuments({ username: 'alice' })).toBe(0);
  });

  it('returns 400 when a nested medicalNeeds field is missing', async (context) => {
    if (!mongod) return context.skip();

    const body = validResidentBody();
    // Drop a nested boolean.
    delete (body.residentProfile.medicalNeeds as { oxygen?: boolean }).oxygen;

    const res = await request(app)
      .post('/api/residents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

    expect(res.status).toBe(400);
    expect(await User.countDocuments({ username: 'alice' })).toBe(0);
  });

  it('returns 409 for a duplicate username', async (context) => {
    if (!mongod) return context.skip();

    await request(app)
      .post('/api/residents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(validResidentBody());

    const dupe = validResidentBody();
    dupe.name = 'Another Alice';
    const res = await request(app)
      .post('/api/residents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(dupe);

    expect(res.status).toBe(409);
    expect(await User.countDocuments({ username: 'alice' })).toBe(1);
  });

  it('scopes the created resident to the acting admin facility, not a body value', async (context) => {
    if (!mongod) return context.skip();

    const otherFacility = await Facility.create({
      name: 'Other Home',
      address: '9 Other Rd',
      status: 'active',
    });

    // Even if a caller tries to smuggle a different facilityId in the body, the
    // created resident is scoped to the admin's own facility (from the token).
    const res = await request(app)
      .post('/api/residents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ...validResidentBody(), facilityId: otherFacility.id });

    expect(res.status).toBe(201);
    expect(res.body.facilityId).toBe(facilityId);
    expect(res.body.facilityId).not.toBe(otherFacility.id);
  });

  it('returns 403 for a non-admin role (case_manager token)', async (context) => {
    if (!mongod) return context.skip();

    const caseManagerToken = signAccessToken({
      userId: 'cm-1',
      role: 'case_manager',
      facilityId,
    });

    const res = await request(app)
      .post('/api/residents')
      .set('Authorization', `Bearer ${caseManagerToken}`)
      .send(validResidentBody());

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
    expect(await User.countDocuments({ username: 'alice' })).toBe(0);
  });

  it('returns 401 without an Authorization header', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app).post('/api/residents').send(validResidentBody());

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });
});
