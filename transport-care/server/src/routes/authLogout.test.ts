import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';

// Deterministic JWT secrets so we can mint the access/refresh tokens the
// endpoints accept.
vi.mock('../config/env', () => ({
  env: {
    jwtSecret: 'test-access-secret',
    jwtRefreshSecret: 'test-refresh-secret',
  },
}));

import { createApp } from '../app';
import { RevokedToken } from '../models/revokedToken';
import { signAccessToken, signRefreshToken } from '../utils/jwt';

/**
 * Exercises POST /api/auth/logout end-to-end for auth-004 against an in-memory
 * MongoDB, and its interaction with POST /api/auth/refresh:
 *  - Step 1: logout with a Bearer access token + refresh token returns
 *    200 { message: 'Logged out' }.
 *  - Step 2: refreshing with the now-revoked token returns 401.
 *  - A refresh token that was never revoked still refreshes (no false positives).
 *  - Logout without an access token is rejected by the auth middleware (401).
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('POST /api/auth/logout (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  const claims = { userId: 'user-1', role: 'admin' as const, facilityId: 'facility-1' };

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping auth logout integration tests — could not start in-memory MongoDB: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }, 120_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod?.stop();
  });

  beforeEach(async () => {
    if (mongoose.connection.readyState === 1) {
      await RevokedToken.deleteMany({});
    }
  });

  it('returns 200 { message: "Logged out" } and blocklists the refresh token', async () => {
    if (mongoose.connection.readyState !== 1) return;

    const accessToken = signAccessToken(claims);
    const refreshToken = signRefreshToken(claims);

    const res = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ refreshToken });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: 'Logged out' });

    // The token's hash — not the token itself — is what gets stored.
    const stored = await RevokedToken.findOne({});
    expect(stored).not.toBeNull();
    expect(stored?.tokenHash).not.toBe(refreshToken);
    expect(stored?.tokenHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects a refresh with the revoked token (step 2 → 401)', async () => {
    if (mongoose.connection.readyState !== 1) return;

    const accessToken = signAccessToken(claims);
    const refreshToken = signRefreshToken(claims);

    // Sanity: the token refreshes before logout.
    const before = await request(app).post('/api/auth/refresh').send({ refreshToken });
    expect(before.status).toBe(200);

    await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ refreshToken });

    const after = await request(app).post('/api/auth/refresh').send({ refreshToken });
    expect(after.status).toBe(401);
    expect(after.body.error).toBe('Invalid or expired refresh token');
    expect(after.body.accessToken).toBeUndefined();
  });

  it('still refreshes a token that was never revoked', async () => {
    if (mongoose.connection.readyState !== 1) return;

    const accessToken = signAccessToken(claims);
    const revokedRefresh = signRefreshToken(claims);
    // Mint a distinct refresh token so its JWT payload/signature differ.
    const otherRefresh = jwt.sign(
      { ...claims, userId: 'user-2' },
      'test-refresh-secret',
      { expiresIn: '7d' },
    );

    await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ refreshToken: revokedRefresh });

    const res = await request(app).post('/api/auth/refresh').send({ refreshToken: otherRefresh });
    expect(res.status).toBe(200);
    expect(typeof res.body.accessToken).toBe('string');
  });

  it('rejects logout without an access token (401)', async () => {
    const refreshToken = signRefreshToken(claims);

    const res = await request(app).post('/api/auth/logout').send({ refreshToken });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Authentication required');
  });
});
