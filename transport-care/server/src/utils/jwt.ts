import jwt, { type SignOptions } from 'jsonwebtoken';
import { env } from '../config/env';
import type { UserRole } from '../models/user';

/**
 * Claims carried by both the access and refresh tokens. `facilityId` is null
 * for the global super_admin, which belongs to no facility.
 */
export interface TokenPayload {
  userId: string;
  role: UserRole;
  facilityId: string | null;
}

/** Access tokens are short-lived (hard constraint: 15 minutes). */
const ACCESS_TOKEN_TTL: SignOptions['expiresIn'] = '15m';

/** Refresh tokens live for the session window (hard constraint: 7 days). */
const REFRESH_TOKEN_TTL: SignOptions['expiresIn'] = '7d';

/** Signs a 15-minute access token with JWT_SECRET. */
export function signAccessToken(payload: TokenPayload): string {
  return jwt.sign(payload, env.jwtSecret, { expiresIn: ACCESS_TOKEN_TTL });
}

/** Signs a 7-day refresh token with JWT_REFRESH_SECRET. */
export function signRefreshToken(payload: TokenPayload): string {
  return jwt.sign(payload, env.jwtRefreshSecret, { expiresIn: REFRESH_TOKEN_TTL });
}
