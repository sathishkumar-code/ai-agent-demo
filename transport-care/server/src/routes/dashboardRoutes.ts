import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { dashboardOverview, dashboardResident } from '../controllers/dashboardController';

/**
 * Dashboard routes mounted under /api/dashboard.
 *
 * GET /overview returns the admin / case-manager dashboard summary (dash-001):
 * the pending-approval count, today's schedule, this week's upcoming trips, and
 * this month's status stats. Restricted to `admin` and `case_manager`.
 *
 * GET /resident returns the resident's own dashboard (dash-002): their upcoming
 * approved/scheduled trips and their last 10 requests. Restricted to `resident`.
 *
 * Every route requires authentication (JWT); a caller outside the allowed roles is
 * refused (403), and the global super_admin (no facilityId) cannot read
 * facility-internal data. The controller scopes every query to the caller's own
 * facility (and, for the resident dashboard, their own id).
 */
export const dashboardRouter: Router = Router();

dashboardRouter.use(authenticate);

dashboardRouter.get('/overview', authorize('admin', 'case_manager'), dashboardOverview);
dashboardRouter.get('/resident', authorize('resident'), dashboardResident);
