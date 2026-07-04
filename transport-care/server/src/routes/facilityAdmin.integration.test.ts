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
import { TransportType, DEFAULT_TRANSPORT_TYPE_NAMES } from '../models/transportType';
import { signAccessToken } from '../utils/jwt';

/**
 * Exercises POST /api/facilities/:facilityId/admin end-to-end against an
 * in-memory MongoDB, covering every verification step of facility-004: a
 * super_admin creates the facility's first admin (201 with the user object and
 * NO password field), that admin can then log in and is reported with role
 * 'admin' and the correct facilityId, and the facility's default transport types
 * are seeded. Also covers 400/404/409/403/401 edge cases.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('POST /api/facilities/:facilityId/admin (integration)', () => {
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
        `Skipping facility admin integration tests — could not start in-memory MongoDB: ${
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

  it('creates an admin (201) with the user object and no password field', async (context) => {
    if (!mongod) return context.skip();
    const facilityId = await seedFacility();

    const res = await request(app)
      .post(`/api/facilities/${facilityId}/admin`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Jane Admin', username: 'jane', password: 'Pass@123' });

    expect(res.status).toBe(201);
    expect(res.body._id).toBeTruthy();
    expect(res.body.name).toBe('Jane Admin');
    expect(res.body.username).toBe('jane');
    expect(res.body.role).toBe('admin');
    expect(res.body.facilityId).toBe(facilityId);

    // No password material leaks in the response.
    expect(res.body.password).toBeUndefined();
    expect(res.body.passwordHash).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('Pass@123');

    // The stored user holds only a bcrypt hash, never the plaintext.
    const stored = await User.findOne({ username: 'jane' });
    expect(stored).not.toBeNull();
    expect(stored?.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(await bcrypt.compare('Pass@123', stored?.passwordHash ?? '')).toBe(true);
  });

  it('lets the new admin log in and reports role admin with the facility id', async (context) => {
    if (!mongod) return context.skip();
    const facilityId = await seedFacility();

    await request(app)
      .post(`/api/facilities/${facilityId}/admin`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Jane Admin', username: 'jane', password: 'Pass@123' });

    const login = await request(app)
      .post('/api/auth/login')
      .send({ username: 'jane', password: 'Pass@123' });

    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe('admin');
    // The admin's facilityId matches the target facility (verification step 3).
    expect(login.body.user.facilityId).toBe(facilityId);
    expect(typeof login.body.accessToken).toBe('string');
  });

  it('seeds the default transport types for the facility', async (context) => {
    if (!mongod) return context.skip();
    const facilityId = await seedFacility();

    await request(app)
      .post(`/api/facilities/${facilityId}/admin`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Jane Admin', username: 'jane', password: 'Pass@123' });

    const types = await TransportType.find({ facilityId }).sort({ name: 1 });
    expect(types).toHaveLength(DEFAULT_TRANSPORT_TYPE_NAMES.length);
    expect(types.map((t) => t.name).sort()).toEqual([...DEFAULT_TRANSPORT_TYPE_NAMES].sort());
    expect(types.every((t) => t.status === 'active')).toBe(true);
  });

  it('returns 400 when a required field is missing', async (context) => {
    if (!mongod) return context.skip();
    const facilityId = await seedFacility();

    const res = await request(app)
      .post(`/api/facilities/${facilityId}/admin`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ username: 'jane', password: 'Pass@123' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
    expect(await User.countDocuments({})).toBe(0);
  });

  it('returns 409 for a duplicate username', async (context) => {
    if (!mongod) return context.skip();
    const facilityId = await seedFacility();

    await request(app)
      .post(`/api/facilities/${facilityId}/admin`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Jane Admin', username: 'jane', password: 'Pass@123' });

    const res = await request(app)
      .post(`/api/facilities/${facilityId}/admin`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Other Jane', username: 'jane', password: 'Pass@456' });

    expect(res.status).toBe(409);
    expect(res.body.error).toBeTruthy();
    expect(await User.countDocuments({ username: 'jane' })).toBe(1);
  });

  it('returns 404 for a non-existent facility id', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post(`/api/facilities/${new mongoose.Types.ObjectId().toString()}/admin`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Jane Admin', username: 'jane', password: 'Pass@123' });

    expect(res.status).toBe(404);
    expect(await User.countDocuments({})).toBe(0);
  });

  it('returns 404 for a malformed facility id', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/facilities/not-an-id/admin')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Jane Admin', username: 'jane', password: 'Pass@123' });

    expect(res.status).toBe(404);
  });

  it('returns 403 for a non-super_admin role', async (context) => {
    if (!mongod) return context.skip();
    const facilityId = await seedFacility();

    const res = await request(app)
      .post(`/api/facilities/${facilityId}/admin`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Jane Admin', username: 'jane', password: 'Pass@123' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
    expect(await User.countDocuments({})).toBe(0);
  });

  it('returns 401 without an Authorization header', async (context) => {
    if (!mongod) return context.skip();
    const facilityId = await seedFacility();

    const res = await request(app)
      .post(`/api/facilities/${facilityId}/admin`)
      .send({ name: 'Jane Admin', username: 'jane', password: 'Pass@123' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });
});
