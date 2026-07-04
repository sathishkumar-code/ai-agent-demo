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
 * Exercises PATCH /api/staff/:id/availability and GET /api/staff/drivers/available
 * end-to-end against an in-memory MongoDB, covering every verification step of
 * staff-004: an admin flips a driver's availability off (which removes them from
 * the available-drivers list) and back on (which restores them), a non-driver
 * target returns 400, and both endpoints are facility-scoped and admin-only.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('driver availability (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let otherFacilityId: string;
  let adminId: string;
  let daveId: string;
  let bobId: string;
  let carlDriverId: string;
  let adminToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping driver-availability integration tests — could not start in-memory MongoDB: ${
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

    const admin = await User.create({
      username: 'amy',
      passwordHash: 'x',
      role: 'admin',
      name: 'Amy Admin',
      facilityId,
      status: 'active',
    });
    adminId = admin.id;

    // Dave the driver — available on creation.
    const dave = await User.create({
      username: 'dave',
      passwordHash: 'x',
      role: 'driver',
      name: 'Dave Driver',
      facilityId,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    daveId = dave.id;

    // Bob is a case_manager (a non-driver) in the same facility.
    const bob = await User.create({
      username: 'bob',
      passwordHash: 'x',
      role: 'case_manager',
      name: 'Bob CM',
      facilityId,
      status: 'active',
    });
    bobId = bob.id;

    // A driver in a DIFFERENT facility — must never be reachable here.
    const carl = await User.create({
      username: 'carl',
      passwordHash: 'x',
      role: 'driver',
      name: 'Carl Other',
      facilityId: otherFacilityId,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    carlDriverId = carl.id;

    adminToken = signAccessToken({ userId: adminId, role: 'admin', facilityId });
  });

  it('sets isAvailable to false and returns it in the response (verification step 1)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .patch(`/api/staff/${daveId}/availability`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAvailable: false });

    expect(res.status).toBe(200);
    expect(res.body.driverProfile.isAvailable).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');

    const stored = await User.findById(daveId);
    expect(stored?.driverProfile?.isAvailable).toBe(false);
  });

  it('removes an unavailable driver from GET /drivers/available (verification step 2)', async (context) => {
    if (!mongod) return context.skip();

    // Available up front.
    const before = await request(app)
      .get('/api/staff/drivers/available')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(before.status).toBe(200);
    expect(before.body.map((d: { name: string }) => d.name)).toContain('Dave Driver');

    await request(app)
      .patch(`/api/staff/${daveId}/availability`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAvailable: false });

    const after = await request(app)
      .get('/api/staff/drivers/available')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(after.status).toBe(200);
    expect(after.body.map((d: { name: string }) => d.name)).not.toContain('Dave Driver');
  });

  it('restores a driver to GET /drivers/available when toggled back on (verification step 3)', async (context) => {
    if (!mongod) return context.skip();

    await request(app)
      .patch(`/api/staff/${daveId}/availability`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAvailable: false });

    await request(app)
      .patch(`/api/staff/${daveId}/availability`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAvailable: true });

    const res = await request(app)
      .get('/api/staff/drivers/available')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.map((d: { name: string }) => d.name)).toContain('Dave Driver');
  });

  it('returns 400 "User is not a driver" for a non-driver target (verification step 4)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .patch(`/api/staff/${bobId}/availability`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAvailable: false });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'User is not a driver' });
  });

  it('rejects a non-boolean isAvailable with 400', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .patch(`/api/staff/${daveId}/availability`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAvailable: 'nope' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();

    // Unchanged.
    const stored = await User.findById(daveId);
    expect(stored?.driverProfile?.isAvailable).toBe(true);
  });

  it('only lists available, active drivers of the acting admin facility', async (context) => {
    if (!mongod) return context.skip();

    // A second driver who is unavailable, and a third who is inactive.
    await User.create({
      username: 'erin',
      passwordHash: 'x',
      role: 'driver',
      name: 'Erin Unavailable',
      facilityId,
      status: 'active',
      driverProfile: { isAvailable: false },
    });
    await User.create({
      username: 'frank',
      passwordHash: 'x',
      role: 'driver',
      name: 'Frank Inactive',
      facilityId,
      status: 'inactive',
      driverProfile: { isAvailable: true },
    });

    const res = await request(app)
      .get('/api/staff/drivers/available')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const names = res.body.map((d: { name: string }) => d.name);
    expect(names).toEqual(['Dave Driver']);
    // Never leaks the other facility's driver.
    expect(names).not.toContain('Carl Other');
  });

  it('returns 404 for a driver in another facility (no cross-facility toggle)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .patch(`/api/staff/${carlDriverId}/availability`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAvailable: false });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Staff member not found' });

    // Carl is untouched.
    const stored = await User.findById(carlDriverId);
    expect(stored?.driverProfile?.isAvailable).toBe(true);
  });

  it('returns 404 for a malformed id', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .patch('/api/staff/not-an-id/availability')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isAvailable: false });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Staff member not found' });
  });

  it('returns 403 for a non-admin role on both endpoints', async (context) => {
    if (!mongod) return context.skip();

    const caseManagerToken = signAccessToken({
      userId: bobId,
      role: 'case_manager',
      facilityId,
    });

    const patchRes = await request(app)
      .patch(`/api/staff/${daveId}/availability`)
      .set('Authorization', `Bearer ${caseManagerToken}`)
      .send({ isAvailable: false });
    expect(patchRes.status).toBe(403);
    expect(patchRes.body).toEqual({ error: 'Access denied' });

    const listRes = await request(app)
      .get('/api/staff/drivers/available')
      .set('Authorization', `Bearer ${caseManagerToken}`);
    expect(listRes.status).toBe(403);
    expect(listRes.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header on both endpoints', async (context) => {
    if (!mongod) return context.skip();

    const patchRes = await request(app)
      .patch(`/api/staff/${daveId}/availability`)
      .send({ isAvailable: false });
    expect(patchRes.status).toBe(401);
    expect(patchRes.body).toEqual({ error: 'Authentication required' });

    const listRes = await request(app).get('/api/staff/drivers/available');
    expect(listRes.status).toBe(401);
    expect(listRes.body).toEqual({ error: 'Authentication required' });
  });
});
