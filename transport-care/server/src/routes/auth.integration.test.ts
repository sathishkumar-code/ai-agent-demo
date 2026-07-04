import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';

// Deterministic JWT secrets so the tests can verify token signatures/claims.
vi.mock('../config/env', () => ({
  env: {
    jwtSecret: 'test-access-secret',
    jwtRefreshSecret: 'test-refresh-secret',
  },
}));

import { createApp } from '../app';
import { User } from '../models/user';

/**
 * Exercises POST /api/auth/login end-to-end against an in-memory MongoDB,
 * covering every verification step of auth-001: success payload + user object,
 * wrong-password 401, deactivated-account 403, and the access/refresh token
 * claims and expiries (15 min / 7 days).
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('POST /api/auth/login (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping auth login integration tests — could not start in-memory MongoDB: ${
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
    if (mongod) await User.deleteMany({});
  });

  async function seedSuperAdmin(): Promise<void> {
    await User.create({
      username: 'superadmin',
      passwordHash: await bcrypt.hash('Admin@123', 12),
      role: 'super_admin',
      name: 'Super Admin',
      status: 'active',
    });
  }

  it('returns 200 with tokens and a user object on valid credentials', async (context) => {
    if (!mongod) return context.skip();
    await seedSuperAdmin();

    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'superadmin', password: 'Admin@123' });

    expect(res.status).toBe(200);
    expect(typeof res.body.accessToken).toBe('string');
    expect(typeof res.body.refreshToken).toBe('string');
    expect(res.body.user.role).toBe('super_admin');
    expect(res.body.user.name).toBe('Super Admin');
    expect(res.body.user.facilityId).toBeNull();
    expect(res.body.user.id).toBeTruthy();
    // The plain-text password must never appear in the response.
    expect(JSON.stringify(res.body)).not.toContain('Admin@123');
  });

  it('signs an access token carrying userId, role, facilityId and a ~15 min expiry', async (context) => {
    if (!mongod) return context.skip();
    await seedSuperAdmin();

    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'superadmin', password: 'Admin@123' });

    const decoded = jwt.verify(res.body.accessToken, 'test-access-secret') as {
      userId: string;
      role: string;
      facilityId: string | null;
      iat: number;
      exp: number;
    };

    expect(decoded.userId).toBe(res.body.user.id);
    expect(decoded.role).toBe('super_admin');
    expect(decoded.facilityId).toBeNull();
    // 15 minutes = 900 seconds (allow a small window for clock drift).
    expect(decoded.exp - decoded.iat).toBe(15 * 60);
  });

  it('signs a refresh token with a ~7 day expiry', async (context) => {
    if (!mongod) return context.skip();
    await seedSuperAdmin();

    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'superadmin', password: 'Admin@123' });

    const decoded = jwt.verify(res.body.refreshToken, 'test-refresh-secret') as {
      iat: number;
      exp: number;
    };

    // 7 days = 604800 seconds.
    expect(decoded.exp - decoded.iat).toBe(7 * 24 * 60 * 60);
  });

  it('returns 401 with a generic message on a wrong password', async (context) => {
    if (!mongod) return context.skip();
    await seedSuperAdmin();

    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'superadmin', password: 'wrong' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid username or password');
    expect(res.body.accessToken).toBeUndefined();
  });

  it('returns 401 for an unknown username', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'nobody', password: 'whatever' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid username or password');
  });

  it('returns 403 for a deactivated account with correct credentials', async (context) => {
    if (!mongod) return context.skip();
    await User.create({
      username: 'ghost',
      passwordHash: await bcrypt.hash('Admin@123', 12),
      role: 'admin',
      name: 'Ghost Admin',
      status: 'inactive',
    });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'ghost', password: 'Admin@123' });

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Account is deactivated');
  });

  it('returns 400 when username or password is missing', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app).post('/api/auth/login').send({ username: 'superadmin' });

    expect(res.status).toBe(400);
  });
});
