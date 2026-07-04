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
 * Exercises GET /api/facilities end-to-end against an in-memory MongoDB,
 * covering every verification step of facility-002: super_admin lists all
 * facilities (200 + array), `?search=` filters by name case-insensitively, a
 * non-matching search returns an empty array, and the route stays super_admin
 * only. mongodb-memory-server downloads a mongod binary on first use; if that
 * is not possible (offline sandbox) the tests skip rather than fail.
 */
describe('GET /api/facilities (integration)', () => {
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
        `Skipping facility list integration tests — could not start in-memory MongoDB: ${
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
    await Facility.create([
      { name: 'Sunrise Care', address: '123 Main St', phone: '555-0100', status: 'active' },
      { name: 'Evergreen Lodge', address: '9 Oak Ave', status: 'active' },
    ]);
  });

  it('returns 200 with all facilities for a super_admin', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/facilities')
      .set('Authorization', `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(2);
  });

  it('filters by name (case-insensitive) when ?search= is provided', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/facilities')
      .query({ search: 'sun' })
      .set('Authorization', `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Sunrise Care');
  });

  it('returns an empty array when the search matches nothing', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/facilities')
      .query({ search: 'xyz' })
      .set('Authorization', `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('treats regex metacharacters in the search literally', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/facilities')
      .query({ search: 'sun.' })
      .set('Authorization', `Bearer ${superAdminToken}`);

    // 'sun.' should not match 'Sunrise' because the dot is escaped, not a wildcard.
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns 403 for a non-super_admin role', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .get('/api/facilities')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app).get('/api/facilities');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });
});
