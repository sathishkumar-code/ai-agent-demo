import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { dashboardOverview } from '../controllers/dashboardController';

/**
 * Dashboard routes mounted under /api/dashboard.
 *
 * GET /overview returns the admin / case-manager dashboard summary (dash-001):
 * the pending-approval count, today's schedule, this week's upcoming trips, and
 * this month's status stats. Every route requires authentication (JWT) and is
 * restricted to `admin` and `case_manager` — a resident or driver is refused
 * (403), and the global super_admin (no facilityId) cannot read facility-internal
 * data. The controller scopes every query to the caller's own facility.
 */
export const dashboardRouter: Router = Router();

dashboardRouter.use(authenticate);

dashboardRouter.get('/overview', authorize('admin', 'case_manager'), dashboardOverview);
