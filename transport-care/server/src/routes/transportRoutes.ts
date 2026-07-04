import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { createTransport } from '../controllers/transportController';

/**
 * Transport routes mounted under /api/transports.
 *
 * Every route requires authentication (JWT). POST creates a transport request and
 * is restricted to `admin` and `case_manager` — a staff-created request is
 * auto-approved (transport-001; see DECISIONS.md). Resident-created requests
 * (which start `pending_approval`) and the role-scoped list are later features
 * (transport-002 / transport-003).
 */
export const transportRouter: Router = Router();

transportRouter.use(authenticate);

transportRouter.post('/', authorize('admin', 'case_manager'), createTransport);
