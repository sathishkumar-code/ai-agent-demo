import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { createResident, listResidents, updateResident } from '../controllers/residentController';

/**
 * Resident routes mounted under /api/residents.
 *
 * Every route requires authentication (JWT) and is restricted to `admin` — only
 * a facility admin manages resident records (case managers work transports, not
 * resident accounts; see DECISIONS.md). POST creates a resident with a medical
 * profile scoped to the acting admin's facility (resident-001); GET lists and
 * searches that facility's residents (resident-002); PUT edits a resident and
 * discharges them via status:'inactive' — a soft delete (resident-003).
 */
export const residentRouter: Router = Router();

residentRouter.use(authenticate);

residentRouter.get('/', authorize('admin'), listResidents);
residentRouter.post('/', authorize('admin'), createResident);
residentRouter.put('/:id', authorize('admin'), updateResident);
