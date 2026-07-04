import { Router } from 'express';
import { login, logout, refresh } from '../controllers/authController';
import { authenticate } from '../middleware/auth';

/** Authentication routes mounted under /api/auth. */
export const authRouter: Router = Router();

authRouter.post('/login', login);
authRouter.post('/refresh', refresh);
// Logout requires a valid access token, then invalidates the refresh token.
authRouter.post('/logout', authenticate, logout);
