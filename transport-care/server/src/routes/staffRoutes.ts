import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { createStaff, listStaff, updateStaff } from '../controllers/staffController';

/**
 * Staff routes mounted under /api/staff.
 *
 * Every route requires authentication (JWT) and is restricted to `admin` — case
 * managers deliberately cannot manage staff records (see DECISIONS.md). POST
 * creates a staff member scoped to the acting admin's facility (staff-001); GET
 * lists/searches that facility's staff (staff-002); PUT edits/deactivates a
 * member of that facility (staff-003).
 */
export const staffRouter: Router = Router();

staffRouter.use(authenticate);

staffRouter.get('/', authorize('admin'), listStaff);
staffRouter.post('/', authorize('admin'), createStaff);
staffRouter.put('/:id', authorize('admin'), updateStaff);
