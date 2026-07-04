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

/**
 * Exercises PUT /api/staff/:id end-to-end against an in-memory MongoDB, covering
 * every verification step of staff-003: an admin edits a member's role/name/
 * contact, deactivates a member (which then blocks them at login), and cannot
 * deactivate their own account. Also proves facility scoping (another facility's
 * staff can't be edited), role enforcement (admin only), validation, and that no
 * password material ever leaks.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('PUT /api/staff/:id (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let otherFacilityId: string;
  let adminId: string;
  let bobId: string;
  let daveId: string;
  let carlId: string;
  let adminToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping staff-update integration tests — could not start in-memory MongoDB: ${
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

    // The acting admin — a real DB user so its _id can be minted into the token,
    // which is required to exercise the self-deactivation guard.
    const admin = await User.create({
      username: 'amy',
      passwordHash: 'x',
      role: 'admin',
      name: 'Amy Admin',
      contactInfo: 'amy@test.com',
      facilityId,
      status: 'active',
    });
    adminId = admin.id;

    // Bob starts as a case_manager with a real password hash so a post-deactivation
    // login can be attempted against the real login controller.
    const bob = await User.create({
      username: 'bob',
      passwordHash: await bcrypt.hash('Pass@123', 12),
      role: 'case_manager',
      name: 'Bob CM',
      contactInfo: 'bob@test.com',
      facilityId,
      status: 'active',
    });
    bobId = bob.id;

    const dave = await User.create({
      username: 'dave',
      passwordHash: 'x',
      role: 'driver',
      name: 'Dave Driver',
      contactInfo: 'dave@test.com',
      facilityId,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    daveId = dave.id;

    // A staff member in a DIFFERENT facility — must never be editable here.
    const carl = await User.create({
      username: 'carl',
      passwordHash: 'x',
      role: 'case_manager',
      name: 'Carl Other',
      facilityId: otherFacilityId,
      status: 'active',
    });
    carlId = carl.id;

    adminToken = signAccessToken({ userId: adminId, role: 'admin', facilityId });
  });

  it("updates a member's role and returns 200 (verification step 1)", async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/staff/${bobId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'driver' });

    expect(res.status).toBe(200);
    expect(res.body.role).toBe('driver');
    // Becoming a driver gains an available profile so they surface in dropdowns.
    expect(res.body.driverProfile).toEqual({ isAvailable: true });
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });

  it('deactivates a member when status is set to inactive (verification step 2)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/staff/${bobId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'inactive' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('inactive');

    const stored = await User.findById(bobId);
    expect(stored?.status).toBe('inactive');
  });

  it('blocks a deactivated member at login with 403 (verification step 3)', async (context) => {
    if (!mongod) return context.skip();

    // Sanity: bob can log in while active.
    const before = await request(app)
      .post('/api/auth/login')
      .send({ username: 'bob', password: 'Pass@123' });
    expect(before.status).toBe(200);

    await request(app)
      .put(`/api/staff/${bobId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'inactive' });

    const after = await request(app)
      .post('/api/auth/login')
      .send({ username: 'bob', password: 'Pass@123' });

    expect(after.status).toBe(403);
    expect(after.body).toEqual({ error: 'Account is deactivated' });
    expect(after.body.accessToken).toBeUndefined();
  });

  it('refuses to let an admin deactivate themselves with 400 (verification step 4)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/staff/${adminId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'inactive' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Cannot deactivate yourself' });

    // The admin is untouched and can still log in later.
    const stored = await User.findById(adminId);
    expect(stored?.status).toBe('active');
  });

  it('lets an admin re-activate themselves (the self-guard only blocks deactivation)', async (context) => {
    if (!mongod) return context.skip();

    await User.findByIdAndUpdate(adminId, { status: 'inactive' });

    const res = await request(app)
      .put(`/api/staff/${adminId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'active' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('active');
  });

  it('updates name and contactInfo', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/staff/${bobId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Bob Manager', contactInfo: 'bob.manager@test.com' });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Bob Manager');
    expect(res.body.contactInfo).toBe('bob.manager@test.com');
    // Unspecified fields are preserved.
    expect(res.body.role).toBe('case_manager');
  });

  it('drops the driverProfile when a driver is moved off the driver role', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/staff/${daveId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'case_manager' });

    expect(res.status).toBe(200);
    expect(res.body.role).toBe('case_manager');
    expect(res.body.driverProfile).toBeUndefined();

    const stored = await User.findById(daveId);
    expect(stored?.driverProfile).toBeUndefined();
  });

  it('rejects an invalid role with 400', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/staff/${bobId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'super_admin' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();

    const stored = await User.findById(bobId);
    expect(stored?.role).toBe('case_manager');
  });

  it('rejects a blank name with 400', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/staff/${bobId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: '   ' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it('rejects an invalid status with 400', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/staff/${bobId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'archived' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it('returns 404 for a staff member in another facility (no cross-facility edit)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/staff/${carlId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Hijacked' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Staff member not found' });

    // Carl is untouched.
    const stored = await User.findById(carlId);
    expect(stored?.name).toBe('Carl Other');
  });

  it('returns 404 for a malformed id', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put('/api/staff/not-an-id')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Nope' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Staff member not found' });
  });

  it('returns 404 for a non-existent id', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/staff/${new mongoose.Types.ObjectId().toString()}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Nope' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Staff member not found' });
  });

  it('returns 403 for a non-admin role', async (context) => {
    if (!mongod) return context.skip();

    const caseManagerToken = signAccessToken({
      userId: bobId,
      role: 'case_manager',
      facilityId,
    });

    const res = await request(app)
      .put(`/api/staff/${daveId}`)
      .set('Authorization', `Bearer ${caseManagerToken}`)
      .send({ name: 'Nope' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app).put(`/api/staff/${bobId}`).send({ name: 'Nope' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });
});
