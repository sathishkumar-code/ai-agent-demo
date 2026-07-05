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
 * Exercises PUT /api/transports/:id/reject end-to-end against an in-memory
 * MongoDB, covering every verification step of transport-006 (Admin or case
 * manager rejects a transport request):
 *
 *  1. Rejecting a pending request with a reason → 200, status 'rejected',
 *     rejectionReason present.
 *  2. An empty reason → 400 { error: 'Rejection reason is required' }.
 *  3. A missing reason field → 400 { error: 'Rejection reason is required' }.
 *  4. The resident can read the reason via GET /api/transports/:id.
 *  5. Rejecting a non-pending (already-rejected/approved) request → 400
 *     { error: 'Request is not pending approval' }.
 *
 * Also confirms case_manager access, resident denial (403), facility scoping
 * (a cross-facility request is invisible → 404), super_admin exclusion (403),
 * and auth (401), plus that no passwordHash leaks.
 *
 * mongodb-memory-server downloads a mongod binary on first use; if that is not
 * possible (offline sandbox) the tests skip rather than fail.
 */
describe('PUT /api/transports/:id/reject (integration)', () => {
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
        `Skipping transport reject integration tests — could not start in-memory MongoDB: ${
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

  it('rejects a pending request with a reason → rejected (step 1)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    const res = await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'No drivers available on that date' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('rejected');
    expect(res.body.rejectionReason).toBe('No drivers available on that date');

    // Persisted.
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('rejected');
    expect(stored?.rejectionReason).toBe('No drivers available on that date');
  });

  it('rejects an empty reason → 400 (step 2)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    const res = await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: '' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Rejection reason is required' });
    // The request is untouched — still pending.
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('pending_approval');
  });

  it('rejects a blank (whitespace-only) reason → 400', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    const res = await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: '   ' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Rejection reason is required' });
  });

  it('rejects a missing reason field → 400 (step 3)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    const res = await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Rejection reason is required' });
  });

  it('lets the resident read the rejection reason via GET /:id (step 4)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    // Staff rejects with a reason.
    await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'Appointment cancelled by clinic' });

    // The resident views their own request and sees the reason.
    const res = await request(app)
      .get(`/api/transports/${id}`)
      .set('Authorization', `Bearer ${aliceToken}`);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('rejected');
    expect(res.body.rejectionReason).toBe('Appointment cancelled by clinic');
  });

  it('rejects rejecting a non-pending request → 400 (step 5)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    // First rejection succeeds.
    await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'No drivers available' });

    // Second rejection on the now-rejected request is a 400.
    const res = await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'Changed my mind' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Request is not pending approval' });
  });

  it('lets a case_manager reject → 200', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    const res = await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${caseManagerToken}`)
      .send({ rejectionReason: 'Insufficient notice' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('rejected');
    expect(res.body.rejectionReason).toBe('Insufficient notice');
    // approvedBy is not stamped on a rejection; caseManagerId is unused here but
    // kept referenced to document that the rejecter is the case manager.
    expect(caseManagerId).toBeTruthy();
  });

  it('forbids a resident from rejecting → 403', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();

    const res = await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ rejectionReason: 'I want to reject my own request' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
    // The request is untouched — still pending.
    const stored = await Transport.findById(id);
    expect(stored?.status).toBe('pending_approval');
  });

  it('does not reject a request in another facility → 404', async ({ skip }) => {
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

    // The Sunrise admin cannot reject Evergreen's request — it is invisible.
    const res = await request(app)
      .put(`/api/transports/${otherTransport.id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'Not mine to reject' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport not found' });
  });

  it('returns 404 for a non-existent transport id', async ({ skip }) => {
    if (!mongod) return skip();
    const missingId = new mongoose.Types.ObjectId().toString();
    const res = await request(app)
      .put(`/api/transports/${missingId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'No such request' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Transport not found' });
  });

  it('returns 403 for a super_admin (no facility scope)', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();
    const token = signAccessToken({ userId: adminId, role: 'super_admin', facilityId: null });

    const res = await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${token}`)
      .send({ rejectionReason: 'Super admin cannot touch this' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Access denied' });
  });

  it('returns 401 without an Authorization header', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();
    const res = await request(app)
      .put(`/api/transports/${id}/reject`)
      .send({ rejectionReason: 'No auth' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Authentication required' });
  });

  it('does not leak passwordHash in the response', async ({ skip }) => {
    if (!mongod) return skip();
    const id = await createPendingTransport();
    const res = await request(app)
      .put(`/api/transports/${id}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rejectionReason: 'No drivers available' });

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    expect(JSON.stringify(res.body)).not.toContain('Pass@123');
  });
});
