import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { createResident } from '../controllers/residentController';

/**
 * Resident routes mounted under /api/residents.
 *
 * Every route requires authentication (JWT) and is restricted to `admin` — only
 * a facility admin manages resident records (case managers work transports, not
 * resident accounts; see DECISIONS.md). POST creates a resident with a medical
 * profile scoped to the acting admin's facility (resident-001).
 */
export const residentRouter: Router = Router();

residentRouter.use(authenticate);

residentRouter.post('/', authorize('admin'), createResident);
