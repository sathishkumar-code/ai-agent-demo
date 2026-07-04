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
import { signAccessToken } from '../utils/jwt';

/**
 * Exercises POST /api/facilities end-to-end against an in-memory MongoDB,
 * covering every verification step of facility-001: a super_admin creates a
 * facility (201 with _id + status 'active' + timestamps), missing required
 * fields return 400, and a non-super_admin role returns 403.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('POST /api/facilities (integration)', () => {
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
        `Skipping facility create integration tests — could not start in-memory MongoDB: ${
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
    if (mongod) await Facility.deleteMany({});
  });

  it('creates a facility and returns 201 with status active and timestamps', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/facilities')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Sunrise Care', address: '123 Main St', phone: '555-0100' });

    expect(res.status).toBe(201);
    expect(res.body._id).toBeTruthy();
    expect(res.body.name).toBe('Sunrise Care');
    expect(res.body.address).toBe('123 Main St');
    expect(res.body.phone).toBe('555-0100');
    expect(res.body.status).toBe('active');
    expect(res.body.createdAt).toBeTruthy();
    expect(res.body.updatedAt).toBeTruthy();

    // It was actually persisted.
    expect(await Facility.countDocuments({})).toBe(1);
  });

  it('returns 400 when the name is empty', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/facilities')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: '' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
    expect(await Facility.countDocuments({})).toBe(0);
  });

  it('returns 400 when the address is missing', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/facilities')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Sunrise Care' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it('returns 403 for a non-super_admin role', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/facilities')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Test', address: '1 Test Rd' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
    expect(await Facility.countDocuments({})).toBe(0);
  });

  it('returns 401 without an Authorization header', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/facilities')
      .send({ name: 'Test', address: '1 Test Rd' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });
});
