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
import { signAccessToken } from '../utils/jwt';

/**
 * Exercises POST /api/staff end-to-end against an in-memory MongoDB, covering
 * every verification step of staff-001: an admin creates a case_manager (201,
 * scoped to the admin's facility) and a driver (driverProfile.isAvailable true),
 * both new users can log in and report their role, an invalid role such as
 * super_admin is rejected with 400, and no password material leaks. Also covers
 * 409 duplicate / 400 missing-field / 403 non-admin / 401 unauthenticated.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('POST /api/staff (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let adminToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping staff integration tests — could not start in-memory MongoDB: ${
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

  beforeEach(async () => {
    if (!mongod) return;
    await Facility.deleteMany({});
    await User.deleteMany({});

    // A real, active facility so that facility-scoped logins are not blocked
    // (facility-003 gates login on the facility being active).
    const facility = await Facility.create({
      name: 'Sunrise Care',
      address: '123 Main St',
      phone: '555-0100',
      status: 'active',
    });
    facilityId = facility.id;

    // The acting admin's token carries their facility — new staff inherit it.
    adminToken = signAccessToken({ userId: 'admin-1', role: 'admin', facilityId });
  });

  it('creates a case_manager (201) scoped to the admin facility, no password', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bob CM',
        role: 'case_manager',
        contactInfo: 'bob@test.com',
        username: 'bob',
        password: 'Pass@123',
      });

    expect(res.status).toBe(201);
    expect(res.body._id).toBeTruthy();
    expect(res.body.name).toBe('Bob CM');
    expect(res.body.username).toBe('bob');
    expect(res.body.role).toBe('case_manager');
    // Scoped to the admin's facility (verification step 1).
    expect(res.body.facilityId).toBe(facilityId);

    // No password material leaks in the response.
    expect(res.body.password).toBeUndefined();
    expect(res.body.passwordHash).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('Pass@123');

    // A case_manager gets no driverProfile.
    expect(res.body.driverProfile).toBeUndefined();

    // The stored user holds only a bcrypt hash, never the plaintext.
    const stored = await User.findOne({ username: 'bob' });
    expect(stored).not.toBeNull();
    expect(stored?.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(await bcrypt.compare('Pass@123', stored?.passwordHash ?? '')).toBe(true);
    expect(stored?.facilityId?.toString()).toBe(facilityId);
  });

  it('defaults driverProfile.isAvailable to true for a driver (201)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Dave Driver',
        role: 'driver',
        contactInfo: 'dave@test.com',
        username: 'dave',
        password: 'Pass@123',
      });

    expect(res.status).toBe(201);
    expect(res.body.role).toBe('driver');
    // Verification step 2: driverProfile.isAvailable is true.
    expect(res.body.driverProfile.isAvailable).toBe(true);

    const stored = await User.findOne({ username: 'dave' });
    expect(stored?.driverProfile?.isAvailable).toBe(true);
  });

  it('lets a new case_manager log in and reports role case_manager', async (context) => {
    if (!mongod) return context.skip();

    await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bob CM',
        role: 'case_manager',
        contactInfo: 'bob@test.com',
        username: 'bob',
        password: 'Pass@123',
      });

    const login = await request(app)
      .post('/api/auth/login')
      .send({ username: 'bob', password: 'Pass@123' });

    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe('case_manager');
    expect(login.body.user.facilityId).toBe(facilityId);
    expect(typeof login.body.accessToken).toBe('string');
  });

  it('lets a new driver log in and reports role driver', async (context) => {
    if (!mongod) return context.skip();

    await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Dave Driver',
        role: 'driver',
        contactInfo: 'dave@test.com',
        username: 'dave',
        password: 'Pass@123',
      });

    const login = await request(app)
      .post('/api/auth/login')
      .send({ username: 'dave', password: 'Pass@123' });

    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe('driver');
  });

  it('rejects role super_admin with 400 and creates no user', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Evil Super',
        role: 'super_admin',
        contactInfo: 'x@test.com',
        username: 'evil',
        password: 'Pass@123',
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
    expect(await User.countDocuments({ username: 'evil' })).toBe(0);
  });

  it('rejects role resident with 400 (not a staff role)', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Rosa Resident',
        role: 'resident',
        contactInfo: 'r@test.com',
        username: 'rosa',
        password: 'Pass@123',
      });

    expect(res.status).toBe(400);
    expect(await User.countDocuments({ username: 'rosa' })).toBe(0);
  });

  it('returns 400 when a required field is missing', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'driver', username: 'nobody', password: 'Pass@123' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
    expect(await User.countDocuments({ username: 'nobody' })).toBe(0);
  });

  it('returns 409 for a duplicate username', async (context) => {
    if (!mongod) return context.skip();

    await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bob CM',
        role: 'case_manager',
        contactInfo: 'bob@test.com',
        username: 'bob',
        password: 'Pass@123',
      });

    const res = await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bob Two',
        role: 'driver',
        contactInfo: 'bob2@test.com',
        username: 'bob',
        password: 'Pass@456',
      });

    expect(res.status).toBe(409);
    expect(await User.countDocuments({ username: 'bob' })).toBe(1);
  });

  it('returns 403 for a non-admin role (case_manager token)', async (context) => {
    if (!mongod) return context.skip();

    const caseManagerToken = signAccessToken({
      userId: 'cm-1',
      role: 'case_manager',
      facilityId,
    });

    const res = await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${caseManagerToken}`)
      .send({
        name: 'Bob CM',
        role: 'case_manager',
        contactInfo: 'bob@test.com',
        username: 'bob',
        password: 'Pass@123',
      });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
    expect(await User.countDocuments({ username: 'bob' })).toBe(0);
  });

  it('returns 401 without an Authorization header', async (context) => {
    if (!mongod) return context.skip();

    const res = await request(app).post('/api/staff').send({
      name: 'Bob CM',
      role: 'case_manager',
      contactInfo: 'bob@test.com',
      username: 'bob',
      password: 'Pass@123',
    });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('scopes the created user to the acting admin facility, not a body value', async (context) => {
    if (!mongod) return context.skip();

    const otherFacility = await Facility.create({
      name: 'Other Home',
      address: '9 Other Rd',
      status: 'active',
    });

    // Even if a caller tries to smuggle a different facilityId in the body, the
    // created user is scoped to the admin's own facility (from the token).
    const res = await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bob CM',
        role: 'case_manager',
        contactInfo: 'bob@test.com',
        username: 'bob',
        password: 'Pass@123',
        facilityId: otherFacility.id,
      });

    expect(res.status).toBe(201);
    expect(res.body.facilityId).toBe(facilityId);
    expect(res.body.facilityId).not.toBe(otherFacility.id);
  });
});
