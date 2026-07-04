import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import {
  createStaff,
  listAvailableDrivers,
  listStaff,
  setDriverAvailability,
  updateStaff,
} from '../controllers/staffController';

/**
 * Staff routes mounted under /api/staff.
 *
 * Every route requires authentication (JWT) and is restricted to `admin` — case
 * managers deliberately cannot manage staff records (see DECISIONS.md). POST
 * creates a staff member scoped to the acting admin's facility (staff-001); GET
 * lists/searches that facility's staff (staff-002); PUT edits/deactivates a
 * member of that facility (staff-003); PATCH toggles a driver's availability and
 * GET /drivers/available lists assignable drivers (staff-004).
 */
export const staffRouter: Router = Router();

staffRouter.use(authenticate);

// Static sub-path registered before `/:id`-style routes so it is never
// swallowed by a dynamic segment.
staffRouter.get('/drivers/available', authorize('admin'), listAvailableDrivers);
staffRouter.get('/', authorize('admin'), listStaff);
staffRouter.post('/', authorize('admin'), createStaff);
staffRouter.put('/:id', authorize('admin'), updateStaff);
staffRouter.patch('/:id/availability', authorize('admin'), setDriverAvailability);
