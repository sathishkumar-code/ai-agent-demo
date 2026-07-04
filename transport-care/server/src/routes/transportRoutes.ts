import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { createTransport, listTransports } from '../controllers/transportController';

/**
 * Transport routes mounted under /api/transports.
 *
 * Every route requires authentication (JWT). POST creates a transport request:
 * staff (`admin`, `case_manager`) requests are auto-approved (transport-001); a
 * `resident` may also create a request for themselves, which enters as
 * `pending_approval` (transport-002; see DECISIONS.md). GET lists requests scoped
 * by role — staff see the whole facility, a resident only their own
 * (transport-003). The controller applies the role-specific rules.
 */
export const transportRouter: Router = Router();

transportRouter.use(authenticate);

transportRouter.get('/', authorize('admin', 'case_manager', 'resident'), listTransports);
transportRouter.post('/', authorize('admin', 'case_manager', 'resident'), createTransport);
