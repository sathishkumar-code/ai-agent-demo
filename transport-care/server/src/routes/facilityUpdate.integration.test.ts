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
 * Exercises PUT /api/facilities/:id and the login facility-status gate
 * end-to-end against an in-memory MongoDB, covering every verification step of
 * facility-003: renaming a facility, deactivating it (status → inactive),
 * blocking that facility's users at login with 403 { error: 'Facility is
 * deactivated' }, and restoring login access on re-activation.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('PUT /api/facilities/:id (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  const superAdminToken = signAccessToken({
    userId: 'super-1',
    role: 'super_admin',
    facilityId: null,
  });
  const adminToken = signAccessToken({
    userId: 'admin-1',
    role: 'admin',
    facilityId: 'facility-1',
  });

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping facility update integration tests — could not start in-memory MongoDB: ${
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
  });

  async function seedFacility(): Promise<string> {
    const facility = await Facility.create({
      name: 'Sunrise Care',
      address: '123 Main St',
      phone: '555-0100',
      status: 'active',
    });
    return facility.id;
  }

  it('renames a facility and returns 200 with the updated document', async (context) => {
    if (!mongod) return context.skip();
    const id = await seedFacility();

    const res = await request(app)
      .put(`/api/facilities/${id}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Sunrise Care Center' });

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Sunrise Care Center');
    // Untouched fields are preserved by the partial update.
    expect(res.body.address).toBe('123 Main St');
    expect(res.body.status).toBe('active');
  });

  it('deactivates a facility when status is set to inactive', async (context) => {
    if (!mongod) return context.skip();
    const id = await seedFacility();

    const res = await request(app)
      .put(`/api/facilities/${id}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ status: 'inactive' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('inactive');
  });

  it('rejects an invalid status value with 400', async (context) => {
    if (!mongod) return context.skip();
    const id = await seedFacility();

    const res = await request(app)
      .put(`/api/facilities/${id}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ status: 'archived' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it('rejects a blank name with 400', async (context) => {
    if (!mongod) return context.skip();
    const id = await seedFacility();

    const res = await request(app)
      .put(`/api/facilities/${id}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: '   ' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it('returns 404 for a non-existent facility id', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put(`/api/facilities/${new mongoose.Types.ObjectId().toString()}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Nowhere' });

    expect(res.status).toBe(404);
  });

  it('returns 404 for a malformed facility id', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .put('/api/facilities/not-an-id')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Nowhere' });

    expect(res.status).toBe(404);
  });

  it('returns 403 for a non-super_admin role', async (context) => {
    if (!mongod) return context.skip();
    const id = await seedFacility();

    const res = await request(app)
      .put(`/api/facilities/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Hijacked' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async (context) => {
    if (!mongod) return context.skip();
    const id = await seedFacility();

    const res = await request(app).put(`/api/facilities/${id}`).send({ name: 'Anon' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('blocks a facility user at login while inactive and restores access on re-activation', async (context) => {
    if (!mongod) return context.skip();
    const id = await seedFacility();

    await User.create({
      username: 'jane',
      passwordHash: await bcrypt.hash('Pass@123', 12),
      role: 'admin',
      name: 'Jane Admin',
      facilityId: new mongoose.Types.ObjectId(id),
      status: 'active',
    });

    // While active, the facility user can log in.
    const before = await request(app)
      .post('/api/auth/login')
      .send({ username: 'jane', password: 'Pass@123' });
    expect(before.status).toBe(200);
    expect(typeof before.body.accessToken).toBe('string');

    // Deactivate the facility.
    await request(app)
      .put(`/api/facilities/${id}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ status: 'inactive' });

    // Login is now blocked with the facility-specific 403.
    const blocked = await request(app)
      .post('/api/auth/login')
      .send({ username: 'jane', password: 'Pass@123' });
    expect(blocked.status).toBe(403);
    expect(blocked.body).toEqual({ error: 'Facility is deactivated' });
    expect(blocked.body.accessToken).toBeUndefined();

    // Re-activate the facility — login works again.
    await request(app)
      .put(`/api/facilities/${id}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ status: 'active' });

    const after = await request(app)
      .post('/api/auth/login')
      .send({ username: 'jane', password: 'Pass@123' });
    expect(after.status).toBe(200);
    expect(typeof after.body.accessToken).toBe('string');
  });

  it('does not gate a super_admin login on any facility (no facilityId)', async (context) => {
    if (!mongod) return context.skip();
    await User.create({
      username: 'superadmin',
      passwordHash: await bcrypt.hash('Admin@123', 12),
      role: 'super_admin',
      name: 'Super Admin',
      status: 'active',
    });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'superadmin', password: 'Admin@123' });

    expect(res.status).toBe(200);
    expect(res.body.user.facilityId).toBeNull();
  });
});
