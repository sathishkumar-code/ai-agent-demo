import type { TokenPayload } from '../utils/jwt';

/**
 * Augments Express's Request so the auth middleware can attach the verified
 * JWT claims (`req.user`) and downstream handlers can read them type-safely.
 */
declare global {
  namespace Express {
    interface Request {
      user?: TokenPayload;
    }
  }
}

export {};
