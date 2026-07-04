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

/** Builds a resident document body for direct model creation. */
function residentDoc(overrides: {
  name: string;
  username: string;
  facilityId: string;
  status?: 'active' | 'inactive';
  roomNumber?: string;
  admissionDate?: string;
}) {
  return {
    username: overrides.username,
    passwordHash: 'x',
    role: 'resident' as const,
    name: overrides.name,
    facilityId: overrides.facilityId,
    status: overrides.status ?? 'active',
    residentProfile: {
      dob: new Date('1945-03-15'),
      roomNumber: overrides.roomNumber ?? '101',
      admissionDate: new Date(overrides.admissionDate ?? '2026-01-10'),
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
 * Exercises GET /api/residents end-to-end against an in-memory MongoDB, covering
 * every verification step of resident-002: an admin lists the residents in their
 * own facility (count), searches by ?search= (name, case-insensitive), filters by
 * ?status=, and a case_manager is refused with 403. Also proves facility scoping
 * (another facility's residents never appear), that staff/super_admin are
 * excluded (role 'resident' only), and no password leakage.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('GET /api/residents (integration)', () => {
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
        `Skipping resident-list integration tests — could not start in-memory MongoDB: ${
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

    // Three residents in the admin's facility: two active, one inactive.
    await User.create(
      residentDoc({ name: 'Alice Resident', username: 'alice', facilityId, roomNumber: '101' }),
    );
    await User.create(
      residentDoc({ name: 'Bob Resident', username: 'bob', facilityId, roomNumber: '102' }),
    );
    await User.create(
      residentDoc({
        name: 'Carol Resident',
        username: 'carol',
        facilityId,
        status: 'inactive',
        roomNumber: '103',
      }),
    );

    // A resident in a DIFFERENT facility — must never appear in the results.
    await User.create(
      residentDoc({ name: 'Zed Other', username: 'zed', facilityId: otherFacilityId }),
    );

    // A staff member (driver) in the admin's facility — role 'resident' only, so excluded.
    await User.create({
      username: 'dave',
      passwordHash: 'x',
      role: 'driver',
      name: 'Dave Driver',
      facilityId,
      status: 'active',
      driverProfile: { isAvailable: true },
    });

    // A global super_admin (no facility) — excluded.
    await User.create({
      username: 'root',
      passwordHash: 'x',
      role: 'super_admin',
      name: 'Root Super',
      status: 'active',
    });

    adminToken = signAccessToken({ userId: 'admin-1', role: 'admin', facilityId });
  });

  it('returns all residents in the admin facility (verification step 1)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/residents')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(3);

    const names = (res.body as Array<{ name: string }>).map((r) => r.name);
    expect(names).toContain('Alice Resident');
    expect(names).toContain('Bob Resident');
    expect(names).toContain('Carol Resident');
    // No cross-facility resident, no staff, no super_admin.
    expect(names).not.toContain('Zed Other');
    expect(names).not.toContain('Dave Driver');
    expect(names).not.toContain('Root Super');

    // Each entry carries the spec's required fields.
    const alice = (res.body as Array<Record<string, unknown>>).find(
      (r) => r.name === 'Alice Resident',
    );
    expect(alice).toBeDefined();
    expect(alice?.status).toBe('active');
    const profile = alice?.residentProfile as { roomNumber: string; admissionDate: string };
    expect(profile.roomNumber).toBe('101');
    expect(profile.admissionDate).toBeTruthy();

    // No password material ever leaves the server.
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });

  it("returns 'Alice Resident' first for ?search=alice (verification step 2)", async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/residents?search=alice')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Alice Resident');

    // Case-insensitive.
    const upper = await request(app)
      .get('/api/residents?search=ALICE')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(upper.body).toHaveLength(1);
    expect(upper.body[0].name).toBe('Alice Resident');
  });

  it('returns only active residents for ?status=active (verification step 3)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/residents?status=active')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    const statuses = (res.body as Array<{ status: string }>).map((r) => r.status);
    expect(statuses).toEqual(['active', 'active']);
  });

  it('returns only inactive residents for ?status=inactive', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/residents?status=inactive')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Carol Resident');
    expect(res.body[0].status).toBe('inactive');
  });

  it('returns an empty array for an unknown status', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/residents?status=discharged')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('treats a regex-metacharacter search literally (no ReDoS/injection)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/residents?search=.*')
      .set('Authorization', `Bearer ${adminToken}`);

    // Escaped, so '.*' matches literally — no resident name contains it.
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
      .get('/api/residents')
      .set('Authorization', `Bearer ${caseManagerToken}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app).get('/api/residents');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('scopes the list to the acting admin facility, not another facility', async (context) => {
    if (!mongod) return context.skip();

    const otherAdminToken = signAccessToken({
      userId: 'admin-2',
      role: 'admin',
      facilityId: otherFacilityId,
    });

    const res = await request(app)
      .get('/api/residents')
      .set('Authorization', `Bearer ${otherAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Zed Other');
  });
});
