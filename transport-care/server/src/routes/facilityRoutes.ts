import { Router, type Request, type Response } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { createFacility } from '../controllers/facilityController';

/**
 * Facility routes mounted under /api/facilities.
 *
 * Every route requires authentication (JWT) and is restricted to super_admin,
 * exercising the auth-002 route-protection middleware. The GET listing here is a
 * protected stub — the searchable facility list is implemented in facility-002.
 */
export const facilityRouter: Router = Router();

facilityRouter.use(authenticate);

facilityRouter.post('/', authorize('super_admin'), createFacility);

facilityRouter.get('/', authorize('super_admin'), (_req: Request, res: Response) => {
  res.status(200).json([]);
});
