import { Router } from 'express';
import { login } from '../controllers/authController';

/** Authentication routes mounted under /api/auth. */
export const authRouter: Router = Router();

authRouter.post('/login', login);
