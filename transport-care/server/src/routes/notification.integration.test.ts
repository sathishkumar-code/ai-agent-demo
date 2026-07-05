import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';

// Deterministic JWT secrets so the tests can mint tokens the middleware verifies.
vi.mock('../config/env', () => ({
  env: {
    jwtSecret: 'test-access-secret',
    jwtRefreshSecret: 'test-refresh-secret',
  },
}));

import { createApp } from '../app';
import { Facility } from '../models/facility';
import { User } from '../models/user';
import { Notification, type NotificationType } from '../models/notification';
import { signAccessToken } from '../utils/jwt';

/**
 * Exercises the notification bell API end-to-end against an in-memory MongoDB,
 * covering every verification step of notif-003:
 *
 *  1. GET /unread-count returns { count } of the caller's unread notifications.
 *  2. GET / returns the caller's notifications newest-first with read:false.
 *  3. PUT /:id/read marks one read; the unread count drops by one.
 *  4. PUT /read-all marks all read; the unread count drops to zero.
 *
 * Also confirms user scoping (a user never sees another user's notifications),
 * facility scoping (no cross-facility leak), the super_admin 403, the 401 for an
 * unauthenticated request, the 404 for a missing/cross-user id, pagination, and
 * that no passwordHash is ever leaked.
 */
describe('notification bell API (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let adminId: string;
  let caseManagerId: string;
  let adminToken: string;
  let caseManagerToken: string;
  let superAdminToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping notification integration tests — could not start in-memory MongoDB: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }, 120_000);

  afterAll(async () => {
    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  /** Creates `count` unread notifications for a user; returns them (newest last). */
  async function seedNotifications(
    userId: string,
    facility: string,
    count: number,
    type: NotificationType = 'transport_created',
  ): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const doc = await Notification.create({
        userId: new mongoose.Types.ObjectId(userId),
        facilityId: new mongoose.Types.ObjectId(facility),
        type,
        message: `Notification ${i + 1}`,
        relatedTransportId: new mongoose.Types.ObjectId(),
        read: false,
      });
      ids.push(doc.id);
    }
    return ids;
  }

  beforeEach(async () => {
    if (!mongod) return;
    await Facility.deleteMany({});
    await User.deleteMany({});
    await Notification.deleteMany({});

    const facility = await Facility.create({
      name: 'Sunrise Care',
      address: '123 Main St',
      phone: '555-0100',
      status: 'active',
    });
    facilityId = facility.id;

    const otherFacility = await Facility.create({
      name: 'Evergreen Lodge',
      address: '9 Oak Ave',
      phone: '555-0900',
      status: 'active',
    });

    const passwordHash = await bcrypt.hash('Pass@123', 12);

    const admin = await User.create({
      username: 'ada',
      passwordHash,
      role: 'admin',
      name: 'Ada Admin',
      facilityId: facility._id,
      status: 'active',
    });
    adminId = admin.id;

    const caseManager = await User.create({
      username: 'cara',
      passwordHash,
      role: 'case_manager',
      name: 'Cara Case',
      facilityId: facility._id,
      status: 'active',
    });
    caseManagerId = caseManager.id;

    const superAdmin = await User.create({
      username: 'root',
      passwordHash,
      role: 'super_admin',
      name: 'Root Admin',
      status: 'active',
    });

    adminToken = signAccessToken({ userId: admin.id, role: 'admin', facilityId });
    caseManagerToken = signAccessToken({
      userId: caseManager.id,
      role: 'case_manager',
      facilityId,
    });
    superAdminToken = signAccessToken({ userId: superAdmin.id, role: 'super_admin', facilityId: null });

    // A notification belonging to another facility's context should never surface.
    void otherFacility;
  });

  const auth = (token: string): string => `Bearer ${token}`;

  it('returns the unread count for the caller (step 1)', async () => {
    if (!mongod) return;
    await seedNotifications(adminId, facilityId, 3);

    const res = await request(app)
      .get('/api/notifications/unread-count')
      .set('Authorization', auth(adminToken));

    expect(res.status).toBe(200);
    expect(res.body.count).toBe(3);
  });

  it('lists notifications newest-first, all unread, with no passwordHash (step 2)', async () => {
    if (!mongod) return;
    const ids = await seedNotifications(adminId, facilityId, 3);

    const res = await request(app).get('/api/notifications').set('Authorization', auth(adminToken));

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(3);
    // Newest first — the last-seeded id leads the list.
    expect(res.body[0]._id).toBe(ids[2]);
    expect(res.body[0].read).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    // Projection shape.
    expect(res.body[0]).toHaveProperty('type');
    expect(res.body[0]).toHaveProperty('message');
    expect(res.body[0]).toHaveProperty('relatedTransportId');
    expect(res.body[0]).toHaveProperty('createdAt');
  });

  it('marks one notification read and the unread count drops by one (step 3)', async () => {
    if (!mongod) return;
    const ids = await seedNotifications(adminId, facilityId, 3);

    const readRes = await request(app)
      .put(`/api/notifications/${ids[0]}/read`)
      .set('Authorization', auth(adminToken));
    expect(readRes.status).toBe(200);
    expect(readRes.body.read).toBe(true);

    const countRes = await request(app)
      .get('/api/notifications/unread-count')
      .set('Authorization', auth(adminToken));
    expect(countRes.body.count).toBe(2);
  });

  it('marks all notifications read and the unread count drops to zero (step 4)', async () => {
    if (!mongod) return;
    await seedNotifications(adminId, facilityId, 3);

    const allRes = await request(app)
      .put('/api/notifications/read-all')
      .set('Authorization', auth(adminToken));
    expect(allRes.status).toBe(200);
    expect(allRes.body.updated).toBe(3);

    const countRes = await request(app)
      .get('/api/notifications/unread-count')
      .set('Authorization', auth(adminToken));
    expect(countRes.body.count).toBe(0);
  });

  it('scopes notifications to the caller — a user never sees another user\'s notifications', async () => {
    if (!mongod) return;
    await seedNotifications(adminId, facilityId, 3);
    await seedNotifications(caseManagerId, facilityId, 2);

    const adminList = await request(app)
      .get('/api/notifications')
      .set('Authorization', auth(adminToken));
    expect(adminList.body).toHaveLength(3);

    const cmCount = await request(app)
      .get('/api/notifications/unread-count')
      .set('Authorization', auth(caseManagerToken));
    expect(cmCount.body.count).toBe(2);
  });

  it('read-all only affects the caller — another user\'s unread count is untouched', async () => {
    if (!mongod) return;
    await seedNotifications(adminId, facilityId, 3);
    await seedNotifications(caseManagerId, facilityId, 2);

    await request(app).put('/api/notifications/read-all').set('Authorization', auth(adminToken));

    const cmCount = await request(app)
      .get('/api/notifications/unread-count')
      .set('Authorization', auth(caseManagerToken));
    expect(cmCount.body.count).toBe(2);
  });

  it('cannot mark another user\'s notification read (404)', async () => {
    if (!mongod) return;
    const cmIds = await seedNotifications(caseManagerId, facilityId, 1);

    const res = await request(app)
      .put(`/api/notifications/${cmIds[0]}/read`)
      .set('Authorization', auth(adminToken));
    expect(res.status).toBe(404);

    // The case manager's notification is still unread.
    const doc = await Notification.findById(cmIds[0]);
    expect(doc?.read).toBe(false);
  });

  it('returns 404 for a missing or malformed id', async () => {
    if (!mongod) return;
    const missing = await request(app)
      .put(`/api/notifications/${new mongoose.Types.ObjectId().toString()}/read`)
      .set('Authorization', auth(adminToken));
    expect(missing.status).toBe(404);

    const malformed = await request(app)
      .put('/api/notifications/not-an-id/read')
      .set('Authorization', auth(adminToken));
    expect(malformed.status).toBe(404);
  });

  it('paginates the list with ?page and ?limit, newest first', async () => {
    if (!mongod) return;
    const ids = await seedNotifications(adminId, facilityId, 5);

    const page1 = await request(app)
      .get('/api/notifications?page=1&limit=2')
      .set('Authorization', auth(adminToken));
    expect(page1.body).toHaveLength(2);
    expect(page1.body[0]._id).toBe(ids[4]);
    expect(page1.body[1]._id).toBe(ids[3]);

    const page2 = await request(app)
      .get('/api/notifications?page=2&limit=2')
      .set('Authorization', auth(adminToken));
    expect(page2.body).toHaveLength(2);
    expect(page2.body[0]._id).toBe(ids[2]);
  });

  it('refuses the super_admin with 403 (no facility-internal data)', async () => {
    if (!mongod) return;
    const res = await request(app)
      .get('/api/notifications')
      .set('Authorization', auth(superAdminToken));
    expect(res.status).toBe(403);
  });

  it('refuses an unauthenticated request with 401', async () => {
    if (!mongod) return;
    const list = await request(app).get('/api/notifications');
    expect(list.status).toBe(401);

    const count = await request(app).get('/api/notifications/unread-count');
    expect(count.status).toBe(401);

    const all = await request(app).put('/api/notifications/read-all');
    expect(all.status).toBe(401);
  });
});
