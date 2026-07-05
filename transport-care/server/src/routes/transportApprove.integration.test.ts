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
import { TransportType } from '../models/transportType';
import { Transport } from '../models/transport';
import { signAccessToken } from '../utils/jwt';

/**
 * Exercises PUT /api/transports/:id/approve end-to-end against an in-memory
 * MongoDB, covering every verification step of transport-005 (Admin or case
 * manager approves a transport request):
 *
 *  1. Approving a pending request with no driver → 200, status 'approved',
 *     approvedBy is the approving admin.
 *  2. Approving a pending request with a driver → 200, status 'scheduled',
 *     assignedDriverId set.
 *  3. Approving an already-approved request → 400 { error: 'Request is not
 *     pending approval' }.
 *  4. A case_manager may approve → 200.
 *  5. A resident may not approve → 403.
 *
 * Also confirms facility scoping (a cross-facility request is invisible → 404),
 * super_admin exclusion (403), driver availability enforcement, and auth.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('PUT /api/transports/:id/approve (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let adminId: string;
  let caseManagerId: string;
  let aliceId: string;
  let driverId: string;
  let physicianTypeId: string;
  let adminToken: string;
  let caseManagerToken: string;
  let aliceToken: string;

  beforeAll(async () => {
    try {
      mongod = await MongoMemoryServer.create({ instance: { dbName: 'transport-care' } });
      await mongoose.connect(mongod.getUri('transport-care'));
    } catch (error) {
      console.warn(
        `Skipping transport approve integration tests — could not start in-memory MongoDB: ${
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

  const needs = {
    wheelchair: false,
    oxygen: false,
    ambulatoryStatus: 'ambulatory' as const,
    specialInstructions: '',
  };

  /** Creates a fresh pending request for Alice and returns its id. */
  async function createPendingTransport(): Promise<string> {
    const transport = await Transport.create({
      facilityId: new mongoose.Types.ObjectId(facilityId),
      residentId: new mongoose.Types.ObjectId(aliceId),
      transportTypeId: new mongoose.Types.ObjectId(physicianTypeId),
      date: '2026-08-10',
      time: '09:00',
      pickupLocation: 'Sunrise Care',
      dropoffLocation: 'Dr. Smith Office',
      returnNeeded: false,
      outsideAgency: false,
      medicalNeeds: needs,
      status: 'pending_approval',
      createdBy: new mongoose.Types.ObjectId(aliceId),
    });
    return transport.id;
  }

  beforeEach(async () => {
    if (!mongod) return;
    await Facility.deleteMany({});
    await User.deleteMany({});
    await TransportType.deleteMany({});
    await Transport.deleteMany({});

    const facility = await Facility.create({
      name: 'Sunrise Care',
      address: '123 Main St',
      phone: '555-0100',
      status: 'active',
    });
    facilityId = facility.id;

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

    const alice = await User.create({
      username: 'alice',
      passwordHash,
      role: 'resident',
      name: 'Alice Resident',
      facilityId: facility._id,
      status: 'active',
      residentProfile: {
        dob: new Date('1945-03-15'),
        roomNumber: '101',
        admissionDate: new Date('2026-01-10'),
        medicalNeeds: { wheelchair: true, oxygen: false, ambulatoryStatus: 'limited_mobility' },
        emergencyContact: { name: 'Bob Family', phone: '555-0200', relationship: 'Son' },
      },
    });
    aliceId = alice.id;

    const driver = await User.create({
      username: 'dave',
      passwordHash,
      role: 'driver',
      name: 'Dave Driver',
      facilityId: facility._id,
      status: 'active',
      driverProfile: { isAvailable: true },
    });
    driverId = driver.id;

    const physicianType = await TransportType.create({
      name: 'Physician Visit',
      facilityId: facility._id,
      status: 'active',
    });
    physicianTypeId = physicianType.id;

    adminToken = signAccessToken({ userId: admin.id, role: 'admin', facilityId });
    caseManagerToken = signAccessToken({
      userId: caseManager.id,
      role: 'case_manager',
      facilityId,
    });
    aliceToken = signAccessToken({ userId: alice.id, role: 'resident', facilityId });
  });

  it('approves a pending request with no driver → approved (step 1)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    const res = await request(app)
      .put(`/api/transports/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('approved');
    expect(res.body.approvedBy).toBe(adminId);
    expect(res.body.assignedDriverId).toBeUndefined();
  });

  it('approves with a driver → scheduled with the driver set (step 2)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    const res = await request(app)
      .put(`/api/transports/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: driverId });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('scheduled');
    expect(res.body.assignedDriverId).toBe(driverId);
    expect(res.body.approvedBy).toBe(adminId);
  });

  it('rejects approving an already-approved request → 400 (step 3)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    // First approval succeeds.
    await request(app)
      .put(`/api/transports/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    // Second approval on the now-approved request is a 400.
    const res = await request(app)
      .put(`/api/transports/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Request is not pending approval' });
  });

  it('lets a case_manager approve → 200 (step 4)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    const res = await request(app)
      .put(`/api/transports/${id}/approve`)
      .set('Authorization', `Bearer ${caseManagerToken}`)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('approved');
    expect(res.body.approvedBy).toBe(caseManagerId);
  });

  it('forbids a resident from approving → 403 (step 5)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    const res = await request(app)
      .put(`/api/transports/${id}/approve`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({});

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
    // The request is untouched — still pending.
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('pending_approval');
  });

  it('rejects an unavailable driver on approval → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();
    // Mark the only driver unavailable.
    await User.updateOne(
      { _id: new mongoose.Types.ObjectId(driverId) },
      { $set: { 'driverProfile.isAvailable': false } },
    );

    const res = await request(app)
      .put(`/api/transports/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedDriverId: driverId });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Assigned driver is not available' });
    // Still pending — the failed approval did not mutate the request.
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('pending_approval');
  });

  it('does not approve a request in another facility → 404', async ({ skip }) => {
    if (!mongod) return skip();
    const otherFacility = await Facility.create({
      name: 'Evergreen Lodge',
      address: '9 Oak Ave',
      phone: '555-0900',
      status: 'active',
    });
    const otherResident = await User.create({
      username: 'olive',
      passwordHash: await bcrypt.hash('Pass@123', 12),
      role: 'resident',
      name: 'Olive Other',
      facilityId: otherFacility._id,
      status: 'active',
      residentProfile: {
        dob: new Date('1938-01-01'),
        roomNumber: '201',
        admissionDate: new Date('2026-03-01'),
        medicalNeeds: { wheelchair: false, oxygen: false, ambulatoryStatus: 'ambulatory' },
        emergencyContact: { name: 'Next', phone: '555-1000', relationship: 'Niece' },
      },
    });
    const otherType = await TransportType.create({
      name: 'Physician Visit',
      facilityId: otherFacility._id,
      status: 'active',
    });
    const otherTransport = await Transport.create({
      facilityId: otherFacility._id,
      residentId: otherResident._id,
      transportTypeId: otherType._id,
      date: '2026-08-11',
      time: '09:00',
      pickupLocation: 'Evergreen Lodge',
      dropoffLocation: 'Elsewhere',
      returnNeeded: false,
      outsideAgency: false,
      medicalNeeds: needs,
      status: 'pending_approval',
      createdBy: otherResident._id,
    });

    // The Sunrise admin cannot approve Evergreen's request — it is invisible.
    const res = await request(app)
      .put(`/api/transports/${otherTransport.id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport not found' });
  });

  it('returns 404 for a non-existent transport id', async ({ skip }) => {
    if (!mongod) return skip();
    const missingId = new mongoose.Types.ObjectId().toString();
    const res = await request(app)
      .put(`/api/transports/${missingId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport not found' });
  });

  it('returns 403 for a super_admin (no facility scope)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();
    const token = signAccessToken({ userId: adminId, role: 'super_admin', facilityId: null });

    const res = await request(app)
      .put(`/api/transports/${id}/approve`)
      .set('Authorization', `Bearer ${token}`)
      .send({});

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();
    const res = await request(app).put(`/api/transports/${id}/approve`).send({});

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('does not leak passwordHash in the response', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();
    const res = await request(app)
      .put(`/api/transports/${id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(JSON.stringify(res.body)).not.toContain('Pass@123');
  });
});
