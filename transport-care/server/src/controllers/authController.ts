import bcrypt from 'bcrypt';
import type { Request, Response } from 'express';
import { User } from '../models/user';
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  type TokenPayload,
} from '../utils/jwt';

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
 * The endpoint is intentionally stateless: it trusts a cryptographically valid
 * refresh token and re-issues from its claims. Server-side revocation of
 * refresh tokens lands with logout (auth-004); until then there is no token
 * store to consult.
 */
export function refresh(req: Request, res: Response): Response {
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

  const accessToken = signAccessToken({
    userId: payload.userId,
    role: payload.role,
    facilityId: payload.facilityId,
  });

  return res.status(200).json({ accessToken });
}
