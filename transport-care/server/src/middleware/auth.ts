import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { verifyAccessToken } from '../utils/jwt';
import type { UserRole } from '../models/user';

const BEARER_PREFIX = 'Bearer ';

/**
 * Authentication guard. Requires a valid `Authorization: Bearer <token>` header,
 * verifies the access token, and attaches the decoded claims to `req.user`.
 *
 * A missing header, a malformed header, or a token that fails verification
 * (bad signature, expired, wrong shape) all return an identical 401 so the
 * response never reveals why authentication failed.
 */
export function authenticate(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;

  if (typeof header !== 'string' || !header.startsWith(BEARER_PREFIX)) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const token = header.slice(BEARER_PREFIX.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    req.user = verifyAccessToken(token);
    next();
  } catch {
    res.status(401).json({ error: 'Authentication required' });
  }
}

/**
 * Role guard. Must run after `authenticate`. Allows the request through only if
 * the authenticated user's role is in the whitelist; otherwise returns 403.
 * Role-based access is enforced here in server middleware, never client-only.
 */
export function authorize(...roles: UserRole[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    next();
  };
}
