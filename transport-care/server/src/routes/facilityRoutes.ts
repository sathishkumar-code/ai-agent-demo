import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import {
  createFacility,
  listFacilities,
  updateFacility,
} from '../controllers/facilityController';

/**
 * Facility routes mounted under /api/facilities.
 *
 * Every route requires authentication (JWT) and is restricted to super_admin,
 * exercising the auth-002 route-protection middleware. GET supports an optional
 * `?search=` filter (facility-002); POST creates a facility (facility-001);
 * PUT /:id edits or deactivates a facility (facility-003).
 */
export const facilityRouter: Router = Router();

facilityRouter.use(authenticate);

facilityRouter.post('/', authorize('super_admin'), createFacility);

facilityRouter.get('/', authorize('super_admin'), listFacilities);

facilityRouter.put('/:id', authorize('super_admin'), updateFacility);
