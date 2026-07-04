import bcrypt from 'bcrypt';
import type { Request, Response } from 'express';
import { User } from '../models/user';
import { signAccessToken, signRefreshToken, type TokenPayload } from '../utils/jwt';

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
