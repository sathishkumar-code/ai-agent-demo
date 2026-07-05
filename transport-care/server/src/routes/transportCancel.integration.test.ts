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
import { Transport, type TransportStatus } from '../models/transport';
import { signAccessToken } from '../utils/jwt';

/**
 * Exercises PUT /api/transports/:id/cancel end-to-end against an in-memory
 * MongoDB, covering every verification step of transport-007 (Cancel a transport
 * request):
 *
 *  1. Admin cancels a 'scheduled' request → 200, status 'cancelled'.
 *  2. Admin cancels a 'completed' request → 400
 *     { error: 'Cannot cancel a completed request' }.
 *  3. Resident cancels their own 'pending_approval' request → 200, status 'cancelled'.
 *  4. Resident cancels their own 'scheduled' request → 403
 *     { error: 'Residents can only cancel pending or approved requests' }.
 *  5. Resident cancels another resident's request → 404.
 *
 * Also confirms case_manager access, a resident cancelling their own 'approved'
 * request, the admin already-cancelled 400, facility scoping (a cross-facility
 * request is invisible → 404), super_admin exclusion (403), auth (401), and that
 * no passwordHash leaks.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('PUT /api/transports/:id/cancel (integration)', () => {
  let mongod: MongoMemoryServer | undefined;
  const app = createApp();

  let facilityId: string;
  let adminId: string;
  let caseManagerId: string;
  let aliceId: string;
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
        `Skipping transport cancel integration tests — could not start in-memory MongoDB: ${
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

  /** Creates a fresh request for Alice in the given status and returns its id. */
  async function createTransportWithStatus(status: TransportStatus): Promise<string> {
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
      status,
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

  it('lets an admin cancel a scheduled request → cancelled (step 1)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('scheduled');

    const res = await request(app)
      .put(`/api/transports/${id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send();

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');

    // Persisted.
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('cancelled');
  });

  it('refuses to cancel a completed request → 400 (step 2)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('completed');

    const res = await request(app)
      .put(`/api/transports/${id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send();

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Cannot cancel a completed request' });
    // The request is untouched — still completed.
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('completed');
  });

  it('lets a resident cancel their own pending request → cancelled (step 3)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('pending_approval');

    const res = await request(app)
      .put(`/api/transports/${id}/cancel`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send();

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('cancelled');
  });

  it('forbids a resident cancelling their own scheduled request → 403 (step 4)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('scheduled');

    const res = await request(app)
      .put(`/api/transports/${id}/cancel`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send();

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: 'Residents can only cancel pending or approved requests',
    });
    // The request is untouched — still scheduled.
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('scheduled');
  });

  it('does not let a resident cancel another resident request → 404 (step 5)', async ({
    skip,
  }) => {
    if (!mongod) return skip();
    // A second resident in the same facility with their own pending request.
    const bob = await User.create({
      username: 'bob',
      passwordHash: await bcrypt.hash('Pass@123', 12),
      role: 'resident',
      name: 'Bob Resident',
      facilityId: new mongoose.Types.ObjectId(facilityId),
      status: 'active',
      residentProfile: {
        dob: new Date('1940-05-05'),
        roomNumber: '102',
        admissionDate: new Date('2026-02-01'),
        medicalNeeds: { wheelchair: false, oxygen: false, ambulatoryStatus: 'ambulatory' },
        emergencyContact: { name: 'Kin', phone: '555-0300', relationship: 'Daughter' },
      },
    });
    const bobTransport = await Transport.create({
      facilityId: new mongoose.Types.ObjectId(facilityId),
      residentId: bob._id,
      transportTypeId: new mongoose.Types.ObjectId(physicianTypeId),
      date: '2026-08-12',
      time: '10:00',
      pickupLocation: 'Sunrise Care',
      dropoffLocation: 'Dr. Smith Office',
      returnNeeded: false,
      outsideAgency: false,
      medicalNeeds: needs,
      status: 'pending_approval',
      createdBy: bob._id,
    });

    // Alice cannot cancel Bob's request — it is invisible to her.
    const res = await request(app)
      .put(`/api/transports/${bobTransport.id}/cancel`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send();

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport not found' });
    // Bob's request is untouched.
    const stored = await Transport.findById(bobTransport.id);
    expect(stored?.status).toBe('pending_approval');
  });

  it('lets a resident cancel their own approved request → cancelled', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('approved');

    const res = await request(app)
      .put(`/api/transports/${id}/cancel`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send();

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
  });

  it('lets a case_manager cancel a scheduled request → cancelled', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('scheduled');

    const res = await request(app)
      .put(`/api/transports/${id}/cancel`)
      .set('Authorization', `Bearer ${caseManagerToken}`)
      .send();

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    // caseManagerId is referenced to document the acting canceller is the case manager.
    expect(caseManagerId).toBeTruthy();
  });

  it('refuses to cancel an already-cancelled request → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('cancelled');

    const res = await request(app)
      .put(`/api/transports/${id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send();

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Request is already cancelled' });
  });

  it('does not cancel a request in another facility → 404', async ({ skip }) => {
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
      status: 'scheduled',
      createdBy: otherResident._id,
    });

    // The Sunrise admin cannot cancel Evergreen's request — it is invisible.
    const res = await request(app)
      .put(`/api/transports/${otherTransport.id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send();

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport not found' });
  });

  it('returns 404 for a non-existent transport id', async ({ skip }) => {
    if (!mongod) return skip();
    const missingId = new mongoose.Types.ObjectId().toString();
    const res = await request(app)
      .put(`/api/transports/${missingId}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send();

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport not found' });
  });

  it('returns 403 for a super_admin (no facility scope)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('scheduled');
    const token = signAccessToken({ userId: adminId, role: 'super_admin', facilityId: null });

    const res = await request(app)
      .put(`/api/transports/${id}/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .send();

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('scheduled');
    const res = await request(app).put(`/api/transports/${id}/cancel`).send();

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('does not leak passwordHash in the response', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createTransportWithStatus('scheduled');
    const res = await request(app)
      .put(`/api/transports/${id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send();

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(JSON.stringify(res.body)).not.toContain('Pass@123');
  });
});
