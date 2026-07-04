import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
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

/**
 * Exercises GET /api/staff end-to-end against an in-memory MongoDB, covering every
 * verification step of staff-002: an admin lists the staff in their own facility
 * (count), filters by ?role=, searches by ?search= (name, case-insensitive), and
 * a case_manager is refused with 403. Also proves facility scoping (another
 * facility's staff never appear), super_admin exclusion, no password leakage, and
 * that an unknown role filter matches nobody.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('GET /api/staff (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let otherFacilityId: string;
  let adminToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping staff-list integration tests — could not start in-memory MongoDB: ${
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

    // Three staff in the admin's facility: an admin, a case_manager, a driver.
    await User.create({
      username: 'amy',
      passwordHash: 'x',
      role: 'admin',
      name: 'Amy Admin',
      contactInfo: 'amy@test.com',
      facilityId,
      status: 'active',
    });
    await User.create({
      username: 'bob',
      passwordHash: 'x',
      role: 'case_manager',
      name: 'Bob CM',
      contactInfo: 'bob@test.com',
      facilityId,
      status: 'active',
    });
    await User.create({
      username: 'dave',
      passwordHash: 'x',
      role: 'driver',
      name: 'Dave Driver',
      contactInfo: 'dave@test.com',
      facilityId,
      status: 'active',
      driverProfile: { isAvailable: true },
    });

    // A driver in a DIFFERENT facility — must never appear in the results.
    await User.create({
      username: 'carl',
      passwordHash: 'x',
      role: 'driver',
      name: 'Carl Other',
      facilityId: otherFacilityId,
      status: 'active',
      driverProfile: { isAvailable: true },
    });

    // A global super_admin (no facility) — must be excluded from the results.
    await User.create({
      username: 'root',
      passwordHash: 'x',
      role: 'super_admin',
      name: 'Root Super',
      status: 'active',
    });

    adminToken = signAccessToken({ userId: 'admin-1', role: 'admin', facilityId });
  });

  it('returns all staff in the admin facility (verification step 1)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/staff')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(3);

    // Only this facility's staff, no cross-facility leak and no super_admin.
    const names = (res.body as Array<{ name: string }>).map((s) => s.name);
    expect(names).toContain('Amy Admin');
    expect(names).toContain('Bob CM');
    expect(names).toContain('Dave Driver');
    expect(names).not.toContain('Carl Other');
    expect(names).not.toContain('Root Super');

    // driverProfile is present for the driver, absent for the others.
    const dave = (res.body as Array<{ name: string; driverProfile?: unknown }>).find(
      (s) => s.name === 'Dave Driver',
    );
    expect(dave?.driverProfile).toEqual({ isAvailable: true });

    // No password material ever leaves the server.
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });

  it('filters to a single role with ?role= (verification step 2)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/staff?role=driver')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    const roles = (res.body as Array<{ role: string }>).map((s) => s.role);
    expect(roles).toEqual(['driver']);
    expect(res.body[0].name).toBe('Dave Driver');
  });

  it('searches by name, case-insensitively, with ?search= (verification step 3)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/staff?search=bob')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Bob CM');

    // Case-insensitive.
    const upper = await request(app)
      .get('/api/staff?search=BOB')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(upper.body).toHaveLength(1);
    expect(upper.body[0].name).toBe('Bob CM');
  });

  it('combines ?search= and ?role= filters', async (context) => {
    if (!mongod) return context.skip();

    // 'a' matches Amy and (case-insensitively) Dave; role=admin narrows to Amy.
    const res = await request(app)
      .get('/api/staff?search=a&role=admin')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Amy Admin');
  });

  it('returns an empty array for an unknown / non-staff role', async (context) => {
    if (!mongod) return context.skip();

    for (const role of ['resident', 'super_admin', 'nonsense']) {
      const res = await request(app)
        .get(`/api/staff?role=${role}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    }
  });

  it('treats a regex-metacharacter search literally (no ReDoS/injection)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/staff?search=.*')
      .set('Authorization', `Bearer ${adminToken}`);

    // Escaped, so '.*' matches literally — no staff name contains it.
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns 403 for a case_manager (admin only, verification step 4)', async (context) => {
    if (!mongod) return context.skip();

    const caseManagerToken = signAccessToken({
      userId: 'cm-1',
      role: 'case_manager',
      facilityId,
    });

    const res = await request(app)
      .get('/api/staff')
      .set('Authorization', `Bearer ${caseManagerToken}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app).get('/api/staff');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('scopes the list to the acting admin facility, not another facility', async (context) => {
    if (!mongod) return context.skip();

    // An admin token for the OTHER facility only sees that facility's staff.
    const otherAdminToken = signAccessToken({
      userId: 'admin-2',
      role: 'admin',
      facilityId: otherFacilityId,
    });

    const res = await request(app)
      .get('/api/staff')
      .set('Authorization', `Bearer ${otherAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Carl Other');
  });
});
