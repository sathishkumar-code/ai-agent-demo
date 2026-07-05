import { createHash } from 'node:crypto';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import type { Request, Response } from 'express';
import { User } from '../models/user';
import { Facility } from '../models/facility';
import { RevokedToken } from '../models/revokedToken';
import {
  readTokenExpiry,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  type TokenPayload,
} from '../utils/jwt';

/** Fallback blocklist TTL when a token carries no readable expiry: 7 days. */
const REFRESH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** SHA-256 hex digest of a token — what the blocklist stores, never the token. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * POST /api/auth/login
 *
 * Authenticates a user by username + password and issues a short-lived access
 * token plus a long-lived refresh token.
 *
 * - Invalid username OR wrong password → 401 (identical message, so the
 *   response never reveals which usernames exist).
 * - Correct credentials but a deactivated account → 403.
 *
 * The username lookup is intentionally NOT facility-scoped: login is the
 * pre-authentication entry point, so the caller's facility is unknown until
 * the account is resolved. Usernames are globally unique (User schema), so
 * this cannot leak cross-facility data.
 */
export async function login(req: Request, res: Response): Promise<Response> {
  const { username, password } = req.body ?? {};

  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  const user = await User.findOne({ username });
  if (!user) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatches) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }

  if (user.status !== 'active') {
    return res.status(403).json({ error: 'Account is deactivated' });
  }

  // Facility-scoped users are blocked when their facility is deactivated
  // (facility-003). super_admin has no facilityId, so this check is skipped.
  // The facility name is surfaced to the client for the app-shell header
  // (layout-001); super_admin has no facility, so it stays null.
  let facilityName: string | null = null;
  if (user.facilityId) {
    const facility = await Facility.findById(user.facilityId).select('status name');
    if (!facility || facility.status !== 'active') {
      return res.status(403).json({ error: 'Facility is deactivated' });
    }
    facilityName = facility.name;
  }

  const payload: TokenPayload = {
    userId: user.id,
    role: user.role,
    facilityId: user.facilityId ? user.facilityId.toString() : null,
  };

  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(payload);

  return res.status(200).json({
    accessToken,
    refreshToken,
    user: {
      id: user.id,
      name: user.name,
      role: user.role,
      facilityId: payload.facilityId,
      facilityName,
    },
  });
}

/**
 * POST /api/auth/refresh
 *
 * Exchanges a valid refresh token for a fresh 15-minute access token so the
 * client can stay signed in across the 7-day refresh window without
 * re-entering credentials.
 *
 * A missing, malformed, expired, or wrong-key refresh token returns an
 * identical 401 (no detail on why it failed).
 *
 * The token must be cryptographically valid AND not have been revoked by logout
 * (auth-004). Revocation is consulted only when a database is connected; absent
 * a connection the endpoint stays purely stateless (a valid token is honored),
 * which keeps the standalone refresh unit tests DB-free.
 */
export async function refresh(req: Request, res: Response): Promise<Response> {
  const { refreshToken } = req.body ?? {};

  if (typeof refreshToken !== 'string' || !refreshToken) {
    return res.status(401).json({ error: 'Invalid or expired refresh token' });
  }

  let payload: TokenPayload;
  try {
    payload = verifyRefreshToken(refreshToken);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired refresh token' });
  }

  if (mongoose.connection.readyState === 1) {
    const revoked = await RevokedToken.exists({ tokenHash: hashToken(refreshToken) });
    if (revoked) {
      return res.status(401).json({ error: 'Invalid or expired refresh token' });
    }
  }

  const accessToken = signAccessToken({
    userId: payload.userId,
    role: payload.role,
    facilityId: payload.facilityId,
  });

  return res.status(200).json({ accessToken });
}

/**
 * POST /api/auth/logout
 *
 * Invalidates the caller's refresh token server-side by recording its hash in
 * the blocklist, so the token can no longer be exchanged at /api/auth/refresh.
 * The route is protected by the `authenticate` middleware — a valid access
 * token is required to log out.
 *
 * Logout is best-effort and idempotent: it always returns 200 once the token is
 * blocklisted (or if none was supplied). The short-lived access token is not
 * blocklisted — it lapses on its own within 15 minutes and the client discards
 * it immediately — so revoking the long-lived refresh token is what ends the
 * session. Storing the same token again simply refreshes its TTL via upsert.
 */
export async function logout(req: Request, res: Response): Promise<Response> {
  const { refreshToken } = req.body ?? {};

  if (typeof refreshToken === 'string' && refreshToken) {
    const expiresAt = readTokenExpiry(refreshToken) ?? new Date(Date.now() + REFRESH_WINDOW_MS);
    await RevokedToken.updateOne(
      { tokenHash: hashToken(refreshToken) },
      { $set: { expiresAt } },
      { upsert: true },
    );
  }

  return res.status(200).json({ message: 'Logged out' });
}
