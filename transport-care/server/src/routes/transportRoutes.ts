import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { createTransport } from '../controllers/transportController';

/**
 * Transport routes mounted under /api/transports.
 *
 * Every route requires authentication (JWT). POST creates a transport request.
 * Staff (`admin`, `case_manager`) requests are auto-approved (transport-001); a
 * `resident` may also create a request for themselves, which enters as
 * `pending_approval` (transport-002; see DECISIONS.md). The controller applies
 * the role-specific rules. The role-scoped list is a later feature (transport-003).
 */
export const transportRouter: Router = Router();

transportRouter.use(authenticate);

transportRouter.post('/', authorize('admin', 'case_manager', 'resident'), createTransport);
