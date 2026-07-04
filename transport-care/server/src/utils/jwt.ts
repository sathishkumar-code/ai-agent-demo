import jwt, { type JwtPayload, type SignOptions } from 'jsonwebtoken';
import { env } from '../config/env';
import { USER_ROLES, type UserRole } from '../models/user';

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

/**
 * Verifies an access token's signature/expiry with JWT_SECRET and returns its
 * claims. Throws if the token is missing, malformed, expired, signed with the
 * wrong key, or does not carry the expected claim shape. Callers (auth
 * middleware) translate any throw into a 401.
 */
export function verifyAccessToken(token: string): TokenPayload {
  return verifyToken(token, env.jwtSecret);
}

/**
 * Verifies a refresh token's signature/expiry with JWT_REFRESH_SECRET and
 * returns its claims. Throws on a missing, malformed, expired, or wrong-key
 * token; the refresh endpoint translates any throw into a 401.
 */
export function verifyRefreshToken(token: string): TokenPayload {
  return verifyToken(token, env.jwtRefreshSecret);
}

/**
 * Reads a token's `exp` claim as a Date without verifying its signature. Used by
 * logout to size a blocklist entry's TTL to the token's own lifetime. Returns
 * null when the token is unparseable or carries no numeric `exp`.
 */
export function readTokenExpiry(token: string): Date | null {
  const decoded = jwt.decode(token);
  if (decoded && typeof decoded === 'object' && typeof decoded.exp === 'number') {
    return new Date(decoded.exp * 1000);
  }
  return null;
}

/** Shared verification + claim-shape validation for both token kinds. */
function verifyToken(token: string, secret: string): TokenPayload {
  const decoded = jwt.verify(token, secret);

  // A string payload means the token was signed with a non-object body, which
  // our signing helpers never produce — treat it as invalid.
  if (typeof decoded === 'string') {
    throw new Error('Invalid token payload');
  }

  const { userId, role, facilityId } = decoded as JwtPayload;

  if (
    typeof userId !== 'string' ||
    typeof role !== 'string' ||
    !USER_ROLES.includes(role as UserRole)
  ) {
    throw new Error('Invalid token payload');
  }

  return {
    userId,
    role: role as UserRole,
    facilityId: typeof facilityId === 'string' ? facilityId : null,
  };
}
