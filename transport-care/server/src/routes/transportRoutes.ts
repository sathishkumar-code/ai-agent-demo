import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import {
  approveTransport,
  cancelTransport,
  createTransport,
  driverSchedule,
  getTransport,
  listTransports,
  rejectTransport,
  updateTransport,
  updateTransportStatus,
} from '../controllers/transportController';

/**
 * Transport routes mounted under /api/transports.
 *
 * Every route requires authentication (JWT). POST creates a transport request:
 * staff (`admin`, `case_manager`) requests are auto-approved (transport-001); a
 * `resident` may also create a request for themselves, which enters as
 * `pending_approval` (transport-002; see DECISIONS.md). GET lists requests scoped
 * by role — staff see the whole facility, a resident only their own
 * (transport-003). GET /:id returns one fully-populated request; a resident may
 * only view their own, and a cross-facility/non-existent id is 404
 * (transport-004). PUT /:id/approve approves a pending resident request —
 * admin/case_manager only, becoming `scheduled` when a driver is assigned or
 * `approved` otherwise (transport-005). PUT /:id/reject rejects a pending resident
 * request with a mandatory reason — admin/case_manager only, becoming `rejected`
 * (transport-006). PUT /:id/cancel cancels a request — admin/case_manager may
 * cancel any non-completed, non-cancelled request, while a resident may cancel only
 * their own pending/approved requests, becoming `cancelled` (transport-007). PUT
 * /:id edits an editable (non-completed, non-cancelled) request — admin/case_manager
 * only, with a driver assignment auto-transitioning an `approved` request to
 * `scheduled` (transport-008). GET /driver/my-schedule returns the logged-in
 * driver's assigned transports for a given day (defaults to today), sorted by time
 * — driver only (driver-001). PUT /:id/status lets the assigned driver advance a
 * trip along scheduled → in_progress → completed — driver only, with invalid
 * transitions rejected (driver-002). The controller applies the role-specific rules.
 */
export const transportRouter: Router = Router();

transportRouter.use(authenticate);

// The driver schedule is a static path and must be registered before `/:id` so it
// is not shadowed by the param route.
transportRouter.get('/driver/my-schedule', authorize('driver'), driverSchedule);
transportRouter.get('/', authorize('admin', 'case_manager', 'resident'), listTransports);
transportRouter.get('/:id', authorize('admin', 'case_manager', 'resident'), getTransport);
transportRouter.post('/', authorize('admin', 'case_manager', 'resident'), createTransport);
transportRouter.put('/:id/approve', authorize('admin', 'case_manager'), approveTransport);
transportRouter.put('/:id/reject', authorize('admin', 'case_manager'), rejectTransport);
transportRouter.put('/:id/cancel', authorize('admin', 'case_manager', 'resident'), cancelTransport);
transportRouter.put('/:id/status', authorize('driver'), updateTransportStatus);
transportRouter.put('/:id', authorize('admin', 'case_manager'), updateTransport);
