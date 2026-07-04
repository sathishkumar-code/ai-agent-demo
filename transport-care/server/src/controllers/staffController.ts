import bcrypt from 'bcrypt';
import { Types } from 'mongoose';
import type { Request, Response } from 'express';
import { User, type UserDocument } from '../models/user';

/** Cost factor for bcrypt password hashing (hard constraint: 12 rounds). */
const BCRYPT_ROUNDS = 12;

/**
 * Roles an admin may assign when creating a staff member. Deliberately excludes
 * `super_admin` (global, seeded only) and `resident` (created via the resident
 * flow, not staff management) — supplying either returns 400.
 */
const CREATABLE_STAFF_ROLES = ['admin', 'case_manager', 'driver'] as const;

type CreatableStaffRole = (typeof CREATABLE_STAFF_ROLES)[number];

/** Narrows an unknown value to a role an admin is allowed to create. */
function isCreatableStaffRole(value: unknown): value is CreatableStaffRole {
  return typeof value === 'string' && (CREATABLE_STAFF_ROLES as readonly string[]).includes(value);
}

/** Escapes regex metacharacters so a raw search string can't crash or ReDoS the query. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Shapes a stored user into the staff-list projection, never leaking passwordHash. */
function toStaffResponse(member: UserDocument): Record<string, unknown> {
  return {
    _id: member.id,
    name: member.name,
    username: member.username,
    role: member.role,
    contactInfo: member.contactInfo,
    facilityId: member.facilityId?.toString(),
    status: member.status,
    ...(member.driverProfile
      ? { driverProfile: { isAvailable: member.driverProfile.isAvailable } }
      : {}),
    createdAt: member.createdAt,
    updatedAt: member.updatedAt,
  };
}

/**
 * GET /api/staff
 *
 * Lists the staff in the acting admin's facility (admin only, enforced by the
 * route's authorize guard). The facilityId is taken from the authenticated token,
 * never the request, so an admin only ever sees their own facility's staff (no
 * cross-facility leak). Results are limited to the staff roles (admin,
 * case_manager, driver): super_admin is never facility-scoped and residents have
 * their own listing (GET /api/residents), so neither appears here.
 *
 * - `?search=` filters by name, case-insensitively (regex-escaped so
 *   metacharacters match literally).
 * - `?role=` narrows to a single staff role; an unknown/non-staff role yields an
 *   empty list rather than silently ignoring the filter.
 *
 * Each entry is an explicit projection (name, role, contactInfo, status, and
 * driverProfile for drivers) so passwordHash never leaves the server.
 */
export async function listStaff(req: Request, res: Response): Promise<Response> {
  const facilityId = req.user?.facilityId;
  if (!facilityId) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const { search, role } = req.query;

  const filter: Record<string, unknown> = {
    facilityId: new Types.ObjectId(facilityId),
  };

  // Restrict to a single staff role when asked; an unknown role matches nobody.
  if (typeof role === 'string' && role.trim()) {
    if (!isCreatableStaffRole(role)) {
      return res.status(200).json([]);
    }
    filter.role = role;
  } else {
    filter.role = { $in: CREATABLE_STAFF_ROLES };
  }

  if (typeof search === 'string' && search.trim()) {
    filter.name = { $regex: escapeRegExp(search.trim()), $options: 'i' };
  }

  const staff = await User.find(filter).sort({ name: 1 });

  return res.status(200).json(staff.map(toStaffResponse));
}

/**
 * POST /api/staff
 *
 * Creates a staff member (admin only, enforced by the route's authorize guard).
 * The new user is scoped to the acting admin's own facility — the facilityId is
 * taken from the authenticated token, never from the request body, so an admin
 * can only ever create users inside their own facility (no cross-facility leak).
 *
 * - `name`, `username`, and `password` are required; a missing/blank value → 400.
 * - `role` must be one of admin | case_manager | driver; anything else (e.g.
 *   super_admin, resident) → 400.
 * - `contactInfo` is optional and stored as-is.
 * - A username already in use returns 409 (usernames are globally unique).
 * - The password is bcrypt-hashed (12 rounds); only the hash is stored.
 * - For role `driver`, a driverProfile is created with `isAvailable: true`.
 * - The response excludes passwordHash entirely.
 */
export async function createStaff(req: Request, res: Response): Promise<Response> {
  // The acting admin's facility scopes the new user. Facility-scoped admins
  // always carry a facilityId; its absence means a mis-scoped caller.
  const facilityId = req.user?.facilityId;
  if (!facilityId) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const { name, role, contactInfo, username, password } = req.body ?? {};

  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Name is required' });
  }
  if (!isCreatableStaffRole(role)) {
    return res.status(400).json({ error: 'Role must be admin, case_manager, or driver' });
  }
  if (typeof username !== 'string' || !username.trim()) {
    return res.status(400).json({ error: 'Username is required' });
  }
  if (typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'Password is required' });
  }

  // Usernames are globally unique; reject a duplicate up front with a clear 409
  // rather than surfacing a raw Mongo duplicate-key error.
  const existing = await User.exists({ username: username.trim() });
  if (existing) {
    return res.status(409).json({ error: 'Username is already taken' });
  }

  const facilityObjectId = new Types.ObjectId(facilityId);
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const staff = await User.create({
    username: username.trim(),
    passwordHash,
    role,
    name: name.trim(),
    contactInfo: typeof contactInfo === 'string' ? contactInfo.trim() : undefined,
    facilityId: facilityObjectId,
    status: 'active',
    // Drivers start available so they surface in driver-selection dropdowns
    // immediately (hard constraint). Non-drivers get no driverProfile at all.
    driverProfile: role === 'driver' ? { isAvailable: true } : undefined,
  });

  // Return an explicit projection so passwordHash never leaks to the client.
  return res.status(201).json({
    _id: staff.id,
    name: staff.name,
    username: staff.username,
    role: staff.role,
    contactInfo: staff.contactInfo,
    facilityId: facilityObjectId.toString(),
    status: staff.status,
    ...(staff.driverProfile
      ? { driverProfile: { isAvailable: staff.driverProfile.isAvailable } }
      : {}),
    createdAt: staff.createdAt,
    updatedAt: staff.updatedAt,
  });
}
