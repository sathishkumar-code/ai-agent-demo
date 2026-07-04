import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { createStaff, listStaff } from '../controllers/staffController';

/**
 * Staff routes mounted under /api/staff.
 *
 * Every route requires authentication (JWT) and is restricted to `admin` — case
 * managers deliberately cannot manage staff records (see DECISIONS.md). POST
 * creates a staff member scoped to the acting admin's facility (staff-001); GET
 * lists/searches that facility's staff (staff-002).
 */
export const staffRouter: Router = Router();

staffRouter.use(authenticate);

staffRouter.get('/', authorize('admin'), listStaff);
staffRouter.post('/', authorize('admin'), createStaff);
