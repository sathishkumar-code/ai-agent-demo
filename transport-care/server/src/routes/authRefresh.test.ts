import { describe, it, expect, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import request from 'supertest';

// Deterministic JWT secrets so we can mint refresh tokens the endpoint accepts
// and decode the access tokens it returns.
vi.mock('../config/env', () => ({
  env: {
    jwtSecret: 'test-access-secret',
    jwtRefreshSecret: 'test-refresh-secret',
  },
}));

import { createApp } from '../app';
import { signRefreshToken } from '../utils/jwt';

/**
 * Exercises POST /api/auth/refresh end-to-end for auth-003. The endpoint is
 * stateless (it re-issues from a cryptographically valid refresh token), so no
 * database is required. Covers: a valid refresh token yields a fresh 15-minute
 * access token carrying the same claims (step 1), and an invalid, expired, or
 * missing refresh token returns 401 (step 2).
 */
describe('POST /api/auth/refresh (integration)', () => {
  const app = createApp();

  const claims = { userId: 'user-1', role: 'admin' as const, facilityId: 'facility-1' };

  it('returns 200 with a new access token for a valid refresh token', async () => {
    const refreshToken = signRefreshToken(claims);

    const res = await request(app).post('/api/auth/refresh').send({ refreshToken });

    expect(res.status).toBe(200);
    expect(typeof res.body.accessToken).toBe('string');
    // No refresh token is re-issued by this endpoint.
    expect(res.body.refreshToken).toBeUndefined();

    // The returned token is a valid 15-minute access token with the same claims.
    const decoded = jwt.verify(res.body.accessToken, 'test-access-secret') as {
      userId: string;
      role: string;
      facilityId: string | null;
      iat: number;
      exp: number;
    };
    expect(decoded.userId).toBe('user-1');
    expect(decoded.role).toBe('admin');
    expect(decoded.facilityId).toBe('facility-1');
    expect(decoded.exp - decoded.iat).toBe(15 * 60);
  });

  it('returns 401 for a garbage refresh token', async () => {
    const res = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: 'expired_or_invalid' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid or expired refresh token');
    expect(res.body.accessToken).toBeUndefined();
  });

  it('returns 401 for an expired refresh token', async () => {
    // Sign directly with the refresh secret but an already-elapsed expiry.
    const expired = jwt.sign(claims, 'test-refresh-secret', { expiresIn: '-1s' });

    const res = await request(app).post('/api/auth/refresh').send({ refreshToken: expired });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid or expired refresh token');
  });

  it('returns 401 for an access token presented as a refresh token', async () => {
    // A token signed with the access secret must not be accepted for refresh.
    const accessAsRefresh = jwt.sign(claims, 'test-access-secret', { expiresIn: '15m' });

    const res = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: accessAsRefresh });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid or expired refresh token');
  });

  it('returns 401 when the refresh token is missing', async () => {
    const res = await request(app).post('/api/auth/refresh').send({});

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid or expired refresh token');
  });
});
