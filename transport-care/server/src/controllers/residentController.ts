import bcrypt from 'bcrypt';
import { Types } from 'mongoose';
import type { Request, Response } from 'express';
import {
  AMBULATORY_STATUSES,
  USER_STATUSES,
  User,
  type AmbulatoryStatus,
  type EmergencyContact,
  type MedicalNeeds,
  type ResidentProfile,
  type UserDocument,
  type UserStatus,
} from '../models/user';

/** Cost factor for bcrypt password hashing (hard constraint: 12 rounds). */
const BCRYPT_ROUNDS = 12;

/** Narrows an unknown value to a valid ambulatory status. */
function isAmbulatoryStatus(value: unknown): value is AmbulatoryStatus {
  return typeof value === 'string' && (AMBULATORY_STATUSES as readonly string[]).includes(value);
}

/** Narrows an unknown value to a valid account status. */
function isUserStatus(value: unknown): value is UserStatus {
  return typeof value === 'string' && (USER_STATUSES as readonly string[]).includes(value);
}

/** Escapes regex metacharacters so a raw search string can't crash or ReDoS the query. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when a value is a present, non-blank string. */
function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** True when a string is a well-formed Mongo ObjectId. */
function isValidObjectId(value: string): boolean {
  return Types.ObjectId.isValid(value);
}

/** Parses a date-like value, returning null if it is missing or not a real date. */
function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Shapes a stored resident into the API projection, never leaking passwordHash. */
function toResidentResponse(resident: UserDocument): Record<string, unknown> {
  const profile = resident.residentProfile;
  return {
    _id: resident.id,
    name: resident.name,
    username: resident.username,
    role: resident.role,
    facilityId: resident.facilityId?.toString(),
    status: resident.status,
    residentProfile: profile
      ? {
          dob: profile.dob,
          roomNumber: profile.roomNumber,
          admissionDate: profile.admissionDate,
          medicalNeeds: {
            wheelchair: profile.medicalNeeds.wheelchair,
            oxygen: profile.medicalNeeds.oxygen,
            ambulatoryStatus: profile.medicalNeeds.ambulatoryStatus,
          },
          emergencyContact: {
            name: profile.emergencyContact.name,
            phone: profile.emergencyContact.phone,
            relationship: profile.emergencyContact.relationship,
          },
        }
      : undefined,
    createdAt: resident.createdAt,
    updatedAt: resident.updatedAt,
  };
}

/**
 * GET /api/residents
 *
 * Lists the residents in the acting admin's facility (admin only, enforced by the
 * route's authorize guard). The facilityId is taken from the authenticated token,
 * never the request, so an admin only ever sees their own facility's residents (no
 * cross-facility leak). Results are limited to role `resident`, so staff and the
 * global super_admin never appear here.
 *
 * - `?search=` filters by name, case-insensitively (regex-escaped so
 *   metacharacters match literally).
 * - `?status=` narrows to 'active' or 'inactive'; an unknown status yields an
 *   empty list rather than silently ignoring the filter.
 *
 * Each entry is the standard resident projection (name, residentProfile with
 * roomNumber/admissionDate, status, …) so passwordHash never leaves the server.
 */
export async function listResidents(req: Request, res: Response): Promise<Response> {
  // The acting admin's facility scopes the listing. Facility-scoped admins always
  // carry a facilityId; its absence means a mis-scoped caller (e.g. super_admin).
  const facilityId = req.user?.facilityId;
  if (!facilityId) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const { search, status } = req.query;

  const filter: Record<string, unknown> = {
    facilityId: new Types.ObjectId(facilityId),
    role: 'resident',
  };

  // Narrow to a single status when asked; an unknown status matches nobody.
  if (typeof status === 'string' && status.trim()) {
    if (!isUserStatus(status)) {
      return res.status(200).json([]);
    }
    filter.status = status;
  }

  if (typeof search === 'string' && search.trim()) {
    filter.name = { $regex: escapeRegExp(search.trim()), $options: 'i' };
  }

  const residents = await User.find(filter).sort({ name: 1 });

  return res.status(200).json(residents.map(toResidentResponse));
}

/**
 * Validates and normalizes the residentProfile payload. Returns either the
 * built profile or a human-readable error message describing the first problem.
 */
function buildResidentProfile(
  raw: unknown,
): { profile: ResidentProfile } | { error: string } {
  if (typeof raw !== 'object' || raw === null) {
    return { error: 'residentProfile is required' };
  }

  const { dob, roomNumber, admissionDate, medicalNeeds, emergencyContact } = raw as Record<
    string,
    unknown
  >;

  const dobDate = parseDate(dob);
  if (!dobDate) {
    return { error: 'residentProfile.dob must be a valid date' };
  }
  if (!isNonBlankString(roomNumber)) {
    return { error: 'residentProfile.roomNumber is required' };
  }
  const admissionDateValue = parseDate(admissionDate);
  if (!admissionDateValue) {
    return { error: 'residentProfile.admissionDate must be a valid date' };
  }

  if (typeof medicalNeeds !== 'object' || medicalNeeds === null) {
    return { error: 'residentProfile.medicalNeeds is required' };
  }
  const { wheelchair, oxygen, ambulatoryStatus } = medicalNeeds as Record<string, unknown>;
  if (typeof wheelchair !== 'boolean') {
    return { error: 'residentProfile.medicalNeeds.wheelchair must be a boolean' };
  }
  if (typeof oxygen !== 'boolean') {
    return { error: 'residentProfile.medicalNeeds.oxygen must be a boolean' };
  }
  if (!isAmbulatoryStatus(ambulatoryStatus)) {
    return {
      error:
        'residentProfile.medicalNeeds.ambulatoryStatus must be ambulatory, non_ambulatory, or limited_mobility',
    };
  }

  if (typeof emergencyContact !== 'object' || emergencyContact === null) {
    return { error: 'residentProfile.emergencyContact is required' };
  }
  const contact = emergencyContact as Record<string, unknown>;
  if (!isNonBlankString(contact.name)) {
    return { error: 'residentProfile.emergencyContact.name is required' };
  }
  if (!isNonBlankString(contact.phone)) {
    return { error: 'residentProfile.emergencyContact.phone is required' };
  }
  if (!isNonBlankString(contact.relationship)) {
    return { error: 'residentProfile.emergencyContact.relationship is required' };
  }

  return {
    profile: {
      dob: dobDate,
      roomNumber: roomNumber.trim(),
      admissionDate: admissionDateValue,
      medicalNeeds: { wheelchair, oxygen, ambulatoryStatus },
      emergencyContact: {
        name: contact.name.trim(),
        phone: contact.phone.trim(),
        relationship: contact.relationship.trim(),
      },
    },
  };
}

/**
 * POST /api/residents
 *
 * Creates a resident account (admin only, enforced by the route's authorize
 * guard). The new user is scoped to the acting admin's own facility — the
 * facilityId is taken from the authenticated token, never from the request body,
 * so an admin can only ever create residents inside their own facility (no
 * cross-facility leak).
 *
 * - `name`, `username`, and `password` are required; a missing/blank value → 400.
 * - `residentProfile` is required and fully validated (dob, roomNumber,
 *   admissionDate, medicalNeeds{wheelchair,oxygen,ambulatoryStatus},
 *   emergencyContact{name,phone,relationship}); any missing/invalid field → 400.
 * - A username already in use returns 409 (usernames are globally unique).
 * - The password is bcrypt-hashed (12 rounds); only the hash is stored.
 * - The account is assigned role `resident` and status `active` by the server.
 * - The response excludes passwordHash entirely.
 */
export async function createResident(req: Request, res: Response): Promise<Response> {
  // The acting admin's facility scopes the new resident. Facility-scoped admins
  // always carry a facilityId; its absence means a mis-scoped caller.
  const facilityId = req.user?.facilityId;
  if (!facilityId) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const { name, username, password, residentProfile } = req.body ?? {};

  if (!isNonBlankString(name)) {
    return res.status(400).json({ error: 'Name is required' });
  }
  if (!isNonBlankString(username)) {
    return res.status(400).json({ error: 'Username is required' });
  }
  if (typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'Password is required' });
  }

  const built = buildResidentProfile(residentProfile);
  if ('error' in built) {
    return res.status(400).json({ error: built.error });
  }

  // Usernames are globally unique; reject a duplicate up front with a clear 409
  // rather than surfacing a raw Mongo duplicate-key error.
  const existing = await User.exists({ username: username.trim() });
  if (existing) {
    return res.status(409).json({ error: 'Username is already taken' });
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const resident = await User.create({
    username: username.trim(),
    passwordHash,
    role: 'resident',
    name: name.trim(),
    facilityId: new Types.ObjectId(facilityId),
    status: 'active',
    residentProfile: built.profile,
  });

  return res.status(201).json(toResidentResponse(resident));
}

/**
 * A partial patch of the editable residentProfile sub-fields. Every key is
 * optional so an admin can update just one field (e.g. only the room number)
 * without resupplying the whole profile.
 */
interface ResidentProfilePatch {
  roomNumber?: string;
  medicalNeeds?: Partial<MedicalNeeds>;
  emergencyContact?: Partial<EmergencyContact>;
}

/**
 * Validates a partial residentProfile edit. Returns `null` when no profile was
 * supplied, the validated patch when the provided sub-fields are well-formed, or
 * a human-readable error describing the first problem. Only the editable
 * sub-fields (roomNumber, medicalNeeds, emergencyContact) are accepted — each is
 * itself validated per-key so partial updates within them are allowed.
 */
function buildResidentProfilePatch(
  raw: unknown,
): { patch: ResidentProfilePatch } | { error: string } | null {
  if (raw === undefined) {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) {
    return { error: 'residentProfile must be an object' };
  }

  const { roomNumber, medicalNeeds, emergencyContact } = raw as Record<string, unknown>;
  const patch: ResidentProfilePatch = {};

  if (roomNumber !== undefined) {
    if (!isNonBlankString(roomNumber)) {
      return { error: 'residentProfile.roomNumber must be a non-empty string' };
    }
    patch.roomNumber = roomNumber.trim();
  }

  if (medicalNeeds !== undefined) {
    if (typeof medicalNeeds !== 'object' || medicalNeeds === null) {
      return { error: 'residentProfile.medicalNeeds must be an object' };
    }
    const { wheelchair, oxygen, ambulatoryStatus } = medicalNeeds as Record<string, unknown>;
    const needs: Partial<MedicalNeeds> = {};
    if (wheelchair !== undefined) {
      if (typeof wheelchair !== 'boolean') {
        return { error: 'residentProfile.medicalNeeds.wheelchair must be a boolean' };
      }
      needs.wheelchair = wheelchair;
    }
    if (oxygen !== undefined) {
      if (typeof oxygen !== 'boolean') {
        return { error: 'residentProfile.medicalNeeds.oxygen must be a boolean' };
      }
      needs.oxygen = oxygen;
    }
    if (ambulatoryStatus !== undefined) {
      if (!isAmbulatoryStatus(ambulatoryStatus)) {
        return {
          error:
            'residentProfile.medicalNeeds.ambulatoryStatus must be ambulatory, non_ambulatory, or limited_mobility',
        };
      }
      needs.ambulatoryStatus = ambulatoryStatus;
    }
    patch.medicalNeeds = needs;
  }

  if (emergencyContact !== undefined) {
    if (typeof emergencyContact !== 'object' || emergencyContact === null) {
      return { error: 'residentProfile.emergencyContact must be an object' };
    }
    const contact = emergencyContact as Record<string, unknown>;
    const built: Partial<EmergencyContact> = {};
    for (const key of ['name', 'phone', 'relationship'] as const) {
      const value = contact[key];
      if (value !== undefined) {
        if (!isNonBlankString(value)) {
          return { error: `residentProfile.emergencyContact.${key} must be a non-empty string` };
        }
        built[key] = value.trim();
      }
    }
    patch.emergencyContact = built;
  }

  return { patch };
}

/**
 * PUT /api/residents/:id
 *
 * Edits a resident and, via status:'inactive', discharges them (admin only,
 * enforced by the route's authorize guard). The resident is looked up scoped to
 * the acting admin's own facility — the facilityId comes from the authenticated
 * token, never the request — and restricted to role `resident`, so an admin can
 * only ever edit their own facility's residents; a resident in another facility
 * (or any non-resident / non-existent id) returns 404, closing any cross-facility
 * leak.
 *
 * Updatable fields:
 * - `name` — a non-blank string.
 * - `status` — 'active' | 'inactive'. Setting 'inactive' discharges the resident:
 *   login is blocked (the login endpoint rejects a non-active account with 403
 *   'Account is deactivated') while the resident record — and any transport
 *   history — is preserved. This is a soft delete; nothing is removed.
 * - `residentProfile` — a partial patch merged onto the existing profile
 *   (roomNumber, medicalNeeds, emergencyContact); only the supplied sub-fields
 *   change, the rest of the profile is preserved.
 *
 * Responds 200 with the standard resident projection so passwordHash never leaks.
 */
export async function updateResident(req: Request, res: Response): Promise<Response> {
  // The acting admin's facility scopes the lookup. Facility-scoped admins always
  // carry a facilityId; its absence means a mis-scoped caller (e.g. super_admin).
  const facilityId = req.user?.facilityId;
  if (!facilityId) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(404).json({ error: 'Resident not found' });
  }

  const { name, status, residentProfile } = req.body ?? {};

  let nameUpdate: string | undefined;
  if (name !== undefined) {
    if (!isNonBlankString(name)) {
      return res.status(400).json({ error: 'Name must be a non-empty string' });
    }
    nameUpdate = name.trim();
  }

  let statusUpdate: UserStatus | undefined;
  if (status !== undefined) {
    if (!isUserStatus(status)) {
      return res.status(400).json({ error: "Status must be 'active' or 'inactive'" });
    }
    statusUpdate = status;
  }

  const profilePatch = buildResidentProfilePatch(residentProfile);
  if (profilePatch && 'error' in profilePatch) {
    return res.status(400).json({ error: profilePatch.error });
  }

  // Facility-scoped, resident-only lookup: an admin can only edit their own
  // facility's residents, and this endpoint never touches staff/super_admin.
  const resident = await User.findOne({
    _id: id,
    facilityId: new Types.ObjectId(facilityId),
    role: 'resident',
  });
  if (!resident) {
    return res.status(404).json({ error: 'Resident not found' });
  }

  if (nameUpdate !== undefined) {
    resident.name = nameUpdate;
  }
  if (statusUpdate !== undefined) {
    resident.status = statusUpdate;
  }
  if (profilePatch && 'patch' in profilePatch && resident.residentProfile) {
    const { patch } = profilePatch;
    if (patch.roomNumber !== undefined) {
      resident.residentProfile.roomNumber = patch.roomNumber;
    }
    if (patch.medicalNeeds) {
      Object.assign(resident.residentProfile.medicalNeeds, patch.medicalNeeds);
    }
    if (patch.emergencyContact) {
      Object.assign(resident.residentProfile.emergencyContact, patch.emergencyContact);
    }
    // Nested subdocument mutations aren't auto-tracked by Mongoose; flag it.
    resident.markModified('residentProfile');
  }

  await resident.save();

  return res.status(200).json(toResidentResponse(resident));
}
