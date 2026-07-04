import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';

// Deterministic JWT secret so we can mint tokens the middleware will verify.
vi.mock('../config/env', () => ({
  env: {
    jwtSecret: 'test-access-secret',
    jwtRefreshSecret: 'test-refresh-secret',
  },
}));

import { createApp } from '../app';
import { signAccessToken } from '../utils/jwt';

/**
 * Exercises the auth-002 route-protection middleware end-to-end through the
 * protected GET /api/facilities route (super_admin only). Covers verification
 * steps 1-4: 401 without a token, 200 with a super_admin token, 403 with an
 * insufficient-role (resident) token, and 401 with a malformed token.
 *
 * No database is needed — the facilities stub returns [] and the middleware
 * only inspects the JWT.
 */
describe('Role-based route protection (integration)', () => {
  const app = createApp();

  const superAdminToken = signAccessToken({
    userId: 'super-1',
    role: 'super_admin',
    facilityId: null,
  });
  const residentToken = signAccessToken({
    userId: 'resident-1',
    role: 'resident',
    facilityId: 'facility-1',
  });

  it('returns 401 { error: "Authentication required" } without an Authorization header', async () => {
    const res = await request(app).get('/api/facilities');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('returns 200 for a super_admin with a valid token', async () => {
    const res = await request(app)
      .get('/api/facilities')
      .set('Authorization', `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns 403 { error: "Access denied" } for a valid token with an insufficient role', async () => {
    const res = await request(app)
      .get('/api/facilities')
      .set('Authorization', `Bearer ${residentToken}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 { error: "Authentication required" } for an invalid token', async () => {
    const res = await request(app)
      .get('/api/facilities')
      .set('Authorization', 'Bearer invalidtoken');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('returns 401 for a malformed Authorization header (no Bearer scheme)', async () => {
    const res = await request(app)
      .get('/api/facilities')
      .set('Authorization', superAdminToken);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });
});
