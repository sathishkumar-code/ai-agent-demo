import bcrypt from 'bcrypt';
import { Types, isValidObjectId } from 'mongoose';
import type { Request, Response } from 'express';
import { Facility, FACILITY_STATUSES, type FacilityStatus } from '../models/facility';
import { User } from '../models/user';
import { seedDefaultTransportTypes } from '../models/transportType';

/** Cost factor for bcrypt password hashing (hard constraint: 12 rounds). */
const BCRYPT_ROUNDS = 12;

/** Escapes regex metacharacters so a raw search string can't crash or ReDoS the query. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * GET /api/facilities
 *
 * Lists all facilities (super_admin only, enforced by the route's authorize
 * guard). Facilities are global entities, so there is deliberately no facilityId
 * scoping — this is the super_admin's out-of-facility management surface.
 *
 * An optional `?search=` query filters by name, case-insensitively, using a
 * Mongoose regex ({ name: { $regex: search, $options: 'i' } }). The search
 * string is regex-escaped so metacharacters match literally. Results are sorted
 * by name for a stable listing.
 */
export async function listFacilities(req: Request, res: Response): Promise<Response> {
  const { search } = req.query;

  const filter =
    typeof search === 'string' && search.trim()
      ? { name: { $regex: escapeRegExp(search.trim()), $options: 'i' } }
      : {};

  const facilities = await Facility.find(filter).sort({ name: 1 });

  return res.status(200).json(facilities);
}

/**
 * POST /api/facilities
 *
 * Creates a facility. Restricted to super_admin by the route's authorize guard.
 * Facilities are global entities (they define the facility scope for everyone
 * else), so there is deliberately no facilityId scoping here — this is the
 * super_admin's out-of-facility management surface.
 *
 * - `name` and `address` are required; a missing or blank value returns 400.
 * - `phone` is optional.
 * - New facilities always start `active`; the client cannot set the status here.
 */
export async function createFacility(req: Request, res: Response): Promise<Response> {
  const { name, address, phone } = req.body ?? {};

  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Name is required' });
  }

  if (typeof address !== 'string' || !address.trim()) {
    return res.status(400).json({ error: 'Address is required' });
  }

  const facility = await Facility.create({
    name: name.trim(),
    address: address.trim(),
    phone: typeof phone === 'string' ? phone.trim() : undefined,
    status: 'active',
  });

  return res.status(201).json(facility);
}

/** Narrows an unknown value to a valid FacilityStatus. */
function isFacilityStatus(value: unknown): value is FacilityStatus {
  return typeof value === 'string' && (FACILITY_STATUSES as readonly string[]).includes(value);
}

/**
 * PUT /api/facilities/:id
 *
 * Updates a facility. Restricted to super_admin by the route's authorize guard.
 * This is a partial update: only the fields present in the body are changed, so
 * the client can rename a facility or flip its status independently.
 *
 * - `name`/`address`, when provided, must be non-blank strings.
 * - `phone`, when provided, is trimmed (an empty string clears it).
 * - `status`, when provided, must be one of the FacilityStatus values.
 * - An invalid id or a facility that doesn't exist returns 404.
 *
 * Setting `status` to `inactive` deactivates the facility; its users are then
 * blocked at login (see the facility check in authController.login).
 */
export async function updateFacility(req: Request, res: Response): Promise<Response> {
  const { id } = req.params;

  if (!isValidObjectId(id)) {
    return res.status(404).json({ error: 'Facility not found' });
  }

  const { name, address, phone, status } = req.body ?? {};
  const update: Partial<{ name: string; address: string; phone: string; status: FacilityStatus }> =
    {};

  if (name !== undefined) {
    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Name must be a non-empty string' });
    }
    update.name = name.trim();
  }

  if (address !== undefined) {
    if (typeof address !== 'string' || !address.trim()) {
      return res.status(400).json({ error: 'Address must be a non-empty string' });
    }
    update.address = address.trim();
  }

  if (phone !== undefined) {
    if (typeof phone !== 'string') {
      return res.status(400).json({ error: 'Phone must be a string' });
    }
    update.phone = phone.trim();
  }

  if (status !== undefined) {
    if (!isFacilityStatus(status)) {
      return res.status(400).json({ error: "Status must be 'active' or 'inactive'" });
    }
    update.status = status;
  }

  const facility = await Facility.findByIdAndUpdate(id, update, {
    new: true,
    runValidators: true,
  });

  if (!facility) {
    return res.status(404).json({ error: 'Facility not found' });
  }

  return res.status(200).json(facility);
}

/**
 * POST /api/facilities/:facilityId/admin
 *
 * Creates the first (or an additional) admin for a facility. Restricted to
 * super_admin by the route's authorize guard. The new user is created with role
 * 'admin', scoped to the target facility, and the same flow seeds the facility's
 * default transport types (facility-004 / ttype-001).
 *
 * - `name`, `username`, and `password` are required; a missing/blank value → 400.
 * - An invalid facility id, or one that doesn't exist, returns 404.
 * - A username already in use returns 409 (usernames are globally unique).
 * - The password is bcrypt-hashed (12 rounds); only the hash is stored.
 * - The response excludes passwordHash entirely.
 */
export async function createFacilityAdmin(req: Request, res: Response): Promise<Response> {
  const { facilityId } = req.params;

  if (!isValidObjectId(facilityId)) {
    return res.status(404).json({ error: 'Facility not found' });
  }

  const facility = await Facility.findById(facilityId).select('_id');
  if (!facility) {
    return res.status(404).json({ error: 'Facility not found' });
  }

  const { name, username, password } = req.body ?? {};

  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Name is required' });
  }
  if (typeof username !== 'string' || !username.trim()) {
    return res.status(400).json({ error: 'Username is required' });
  }
  if (typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'Password is required' });
  }

  const facilityObjectId = new Types.ObjectId(facilityId);

  // Usernames are globally unique; reject a duplicate up front with a clear 409
  // rather than surfacing a raw Mongo duplicate-key error.
  const existing = await User.exists({ username: username.trim() });
  if (existing) {
    return res.status(409).json({ error: 'Username is already taken' });
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const admin = await User.create({
    username: username.trim(),
    passwordHash,
    role: 'admin',
    name: name.trim(),
    facilityId: facilityObjectId,
    status: 'active',
  });

  // Seed the facility's default transport type categories (idempotent).
  await seedDefaultTransportTypes(facilityObjectId);

  // Return an explicit projection so passwordHash never leaks to the client.
  return res.status(201).json({
    _id: admin.id,
    name: admin.name,
    username: admin.username,
    role: admin.role,
    facilityId: facilityObjectId.toString(),
    status: admin.status,
    createdAt: admin.createdAt,
    updatedAt: admin.updatedAt,
  });
}
