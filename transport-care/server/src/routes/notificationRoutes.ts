import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  unreadCount,
} from '../controllers/notificationController';

/**
 * Notification routes mounted under /api/notifications (notif-003).
 *
 * Every route requires authentication (JWT) and is restricted to the facility
 * roles — admin, case_manager, driver, and resident. The global super_admin has
 * no facility and no facility-internal notifications, so it is refused (403),
 * preserving the super-admin data-isolation constraint.
 *
 * GET / returns the caller's own notifications, newest first, paginated. GET
 * /unread-count returns { count } of the caller's unread notifications. PUT
 * /:id/read marks one of the caller's notifications read. PUT /read-all marks
 * all of the caller's unread notifications read. Every query is scoped by the
 * caller's own userId AND facilityId taken from the token, so a user only ever
 * touches their own notifications and never any from another facility.
 */
export const notificationRouter: Router = Router();

notificationRouter.use(authenticate);
notificationRouter.use(authorize('admin', 'case_manager', 'driver', 'resident'));

// Static paths are registered before the `/:id/read` param route so they are
// not shadowed by it.
notificationRouter.get('/unread-count', unreadCount);
notificationRouter.put('/read-all', markAllNotificationsRead);
notificationRouter.get('/', listNotifications);
notificationRouter.put('/:id/read', markNotificationRead);
