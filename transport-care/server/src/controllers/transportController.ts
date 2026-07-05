import { Types } from 'mongoose';
import type { Request, Response } from 'express';
import {
  AMBULATORY_STATUSES,
  User,
  type AmbulatoryStatus,
  type ResidentProfile,
} from '../models/user';
import { TransportType } from '../models/transportType';
import {
  Transport,
  type TransportAttributes,
  type TransportDocument,
  type TransportMedicalNeeds,
  type TransportStatus,
} from '../models/transport';
import {
  notifyTransportApproved,
  notifyTransportAssigned,
  notifyTransportCancelled,
  notifyTransportCreated,
  notifyTransportRejected,
  notifyTransportStatusChanged,
} from '../services/notificationService';

/** Narrows an unknown value to a valid ambulatory status. */
function isAmbulatoryStatus(value: unknown): value is AmbulatoryStatus {
  return typeof value === 'string' && (AMBULATORY_STATUSES as readonly string[]).includes(value);
}

/** True when a value is a present, non-blank string. */
function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** True when a string is a well-formed Mongo ObjectId. */
function isValidObjectId(value: unknown): value is string {
  return typeof value === 'string' && Types.ObjectId.isValid(value);
}

/** True when a value is a HH:MM (24h) time string. */
function isTimeString(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim());
}

/**
 * A reference populated with just its `name` (via `.populate('field', 'name')`).
 * The lookup lands as a lean sub-object carrying `_id` and `name`.
 */
interface PopulatedName {
  _id: Types.ObjectId | string;
  name: string;
}

/** Extracts the id string from a ref that may be a bare ObjectId or a populated doc. */
function refId(ref: unknown): string | undefined {
  if (ref === undefined || ref === null) {
    return undefined;
  }
  if (typeof ref === 'object' && '_id' in (ref as Record<string, unknown>)) {
    return String((ref as { _id: unknown })._id);
  }
  return String(ref);
}

/**
 * Shapes a populated ref into a `{ _id, name }` object, or null when it is
 * absent/unpopulated (e.g. a transport with no assigned driver).
 */
function refNameObject(ref: unknown): { _id: string; name: string } | null {
  if (ref && typeof ref === 'object' && '_id' in (ref as Record<string, unknown>) &&
    'name' in (ref as Record<string, unknown>)) {
    const populated = ref as PopulatedName;
    return { _id: String(populated._id), name: populated.name };
  }
  return null;
}

/** Shapes a stored transport into the API projection. */
function toTransportResponse(transport: TransportDocument): Record<string, unknown> {
  const needs = transport.medicalNeeds;
  return {
    _id: transport.id,
    facilityId: transport.facilityId.toString(),
    residentId: transport.residentId.toString(),
    transportTypeId: transport.transportTypeId.toString(),
    date: transport.date,
    time: transport.time,
    pickupLocation: transport.pickupLocation,
    dropoffLocation: transport.dropoffLocation,
    returnNeeded: transport.returnNeeded,
    returnTime: transport.returnTime,
    assignedDriverId: transport.assignedDriverId?.toString(),
    outsideAgency: transport.outsideAgency,
    medicalNeeds: {
      wheelchair: needs.wheelchair,
      oxygen: needs.oxygen,
      ambulatoryStatus: needs.ambulatoryStatus,
      specialInstructions: needs.specialInstructions,
    },
    notes: transport.notes,
    status: transport.status,
    createdBy: transport.createdBy.toString(),
    approvedBy: transport.approvedBy?.toString(),
    rejectionReason: transport.rejectionReason,
    createdAt: transport.createdAt,
    updatedAt: transport.updatedAt,
  };
}

/**
 * Validates and normalizes a supplied medicalNeeds payload. Returns the built
 * needs or a human-readable error describing the first problem. `specialInstructions`
 * is optional and defaults to an empty string.
 */
function buildMedicalNeeds(raw: unknown): { needs: TransportMedicalNeeds } | { error: string } {
  if (typeof raw !== 'object' || raw === null) {
    return { error: 'medicalNeeds must be an object' };
  }
  const { wheelchair, oxygen, ambulatoryStatus, specialInstructions } = raw as Record<
    string,
    unknown
  >;
  if (typeof wheelchair !== 'boolean') {
    return { error: 'medicalNeeds.wheelchair must be a boolean' };
  }
  if (typeof oxygen !== 'boolean') {
    return { error: 'medicalNeeds.oxygen must be a boolean' };
  }
  if (!isAmbulatoryStatus(ambulatoryStatus)) {
    return {
      error:
        'medicalNeeds.ambulatoryStatus must be ambulatory, non_ambulatory, or limited_mobility',
    };
  }
  if (specialInstructions !== undefined && typeof specialInstructions !== 'string') {
    return { error: 'medicalNeeds.specialInstructions must be a string' };
  }
  return {
    needs: {
      wheelchair,
      oxygen,
      ambulatoryStatus,
      specialInstructions:
        typeof specialInstructions === 'string' ? specialInstructions.trim() : '',
    },
  };
}

/**
 * POST /api/transports
 *
 * Creates a transport request. The route's authorize guard admits `admin`,
 * `case_manager`, and `resident`; the caller's role selects the workflow:
 *
 * - Staff (`admin`/`case_manager`) requests are auto-approved (transport-001):
 *   `approvedBy` is set to the creator and the status is `scheduled` when a
 *   driver or outside agency is assigned, otherwise `approved`. Staff pick the
 *   resident, and may assign a driver or an outside agency.
 * - Resident requests (transport-002) enter as `pending_approval` and carry no
 *   `approvedBy` (a staff member approves later). A resident always books for
 *   themselves: the `residentId` is forced to the logged-in user's id (a body
 *   value is ignored and cannot be overridden), and `assignedDriverId` /
 *   `outsideAgency` are stripped — a resident cannot self-assign transport.
 *
 * The transport is scoped to the acting user's own facility — the facilityId is
 * taken from the authenticated token, never the request body — and every
 * referenced entity (resident, transport type, driver) is looked up within that
 * facility, so there is no cross-facility leak.
 *
 * - `residentId` (staff only), `transportTypeId`, `date`, `time`,
 *   `pickupLocation`, `dropoffLocation`, `returnNeeded` are required; a
 *   missing/invalid value → 400.
 * - `date`+`time` must resolve to a moment in the future (DECISIONS.md) → 400.
 * - The resident must exist in the facility (role `resident`) → 404 otherwise.
 * - The transport type must exist and be active in the facility → 404 otherwise.
 * - `assignedDriverId` is optional (staff only); when given, the driver must be
 *   an active, available in-house driver in the facility (hard constraint) → 400.
 * - `medicalNeeds` is optional; when omitted it defaults from the resident's
 *   profile (with empty specialInstructions). When supplied it is fully validated.
 * - Returns 201 with the created transport.
 */
export async function createTransport(req: Request, res: Response): Promise<Response> {
  // The acting user's facility scopes the transport. Facility-scoped users always
  // carry a facilityId; its absence means a mis-scoped caller (e.g. the global
  // super_admin, who cannot access facility-internal data).
  const facilityId = req.user?.facilityId;
  const creatorId = req.user?.userId;
  if (!facilityId || !creatorId) {
    return res.status(403).json({ error: 'Access denied' });
  }
  // A resident books only for themselves and cannot assign a driver/agency; staff
  // pick the resident and may schedule a driver. The role drives every difference.
  const isResident = req.user?.role === 'resident';

  const {
    residentId,
    transportTypeId,
    date,
    time,
    pickupLocation,
    dropoffLocation,
    returnNeeded,
    returnTime,
    assignedDriverId,
    outsideAgency,
    medicalNeeds,
    notes,
  } = req.body ?? {};

  // A resident's transport is always for themselves — the body residentId is
  // ignored so it cannot be overridden. Staff supply the resident explicitly.
  const effectiveResidentId = isResident ? creatorId : residentId;
  if (!isValidObjectId(effectiveResidentId)) {
    return res.status(400).json({ error: 'residentId is required' });
  }
  if (!isValidObjectId(transportTypeId)) {
    return res.status(400).json({ error: 'transportTypeId is required' });
  }
  if (!isNonBlankString(date)) {
    return res.status(400).json({ error: 'date is required' });
  }
  if (!isTimeString(time)) {
    return res.status(400).json({ error: 'time must be a HH:MM value' });
  }
  if (!isNonBlankString(pickupLocation)) {
    return res.status(400).json({ error: 'pickupLocation is required' });
  }
  if (!isNonBlankString(dropoffLocation)) {
    return res.status(400).json({ error: 'dropoffLocation is required' });
  }
  if (typeof returnNeeded !== 'boolean') {
    return res.status(400).json({ error: 'returnNeeded must be a boolean' });
  }

  // A return trip needs a valid time; when no return is needed the field is ignored.
  let returnTimeValue: string | undefined;
  if (returnNeeded) {
    if (returnTime !== undefined && !isTimeString(returnTime)) {
      return res.status(400).json({ error: 'returnTime must be a HH:MM value' });
    }
    returnTimeValue = isTimeString(returnTime) ? returnTime.trim() : undefined;
  }

  // Residents cannot flag an outside agency — the field is stripped for them.
  let outsideAgencyValue = false;
  if (!isResident && outsideAgency !== undefined) {
    if (typeof outsideAgency !== 'boolean') {
      return res.status(400).json({ error: 'outsideAgency must be a boolean' });
    }
    outsideAgencyValue = outsideAgency;
  }

  if (notes !== undefined && typeof notes !== 'string') {
    return res.status(400).json({ error: 'notes must be a string' });
  }

  // Transport is advance-booking only: the trip must be in the future (DECISIONS.md).
  const scheduledAt = new Date(`${date.trim()}T${time.trim()}:00`);
  if (Number.isNaN(scheduledAt.getTime())) {
    return res.status(400).json({ error: 'date and time must form a valid date' });
  }
  if (scheduledAt.getTime() <= Date.now()) {
    return res.status(400).json({ error: 'Transport date must be in the future' });
  }

  const facilityObjectId = new Types.ObjectId(facilityId);

  // Resident must belong to this facility (no cross-facility leak). For a resident
  // caller this resolves to their own account; for staff, the chosen resident.
  const resident = await User.findOne({
    _id: effectiveResidentId,
    facilityId: facilityObjectId,
    role: 'resident',
  });
  if (!resident) {
    return res.status(404).json({ error: 'Resident not found' });
  }

  // Transport type must be an active type of this facility (deactivated types are
  // not selectable — see DECISIONS.md).
  const transportType = await TransportType.findOne({
    _id: transportTypeId,
    facilityId: facilityObjectId,
    status: 'active',
  });
  if (!transportType) {
    return res.status(404).json({ error: 'Transport type not found' });
  }

  // Optional driver: must be an active, available in-house driver of this facility
  // (hard constraint: only available drivers are assignable). Residents cannot
  // assign a driver — the field is stripped for them (a staff approver assigns one).
  let assignedDriverObjectId: Types.ObjectId | undefined;
  if (
    !isResident &&
    assignedDriverId !== undefined &&
    assignedDriverId !== null &&
    assignedDriverId !== ''
  ) {
    if (!isValidObjectId(assignedDriverId)) {
      return res.status(400).json({ error: 'assignedDriverId is invalid' });
    }
    const driver = await User.findOne({
      _id: assignedDriverId,
      facilityId: facilityObjectId,
      role: 'driver',
      status: 'active',
      'driverProfile.isAvailable': true,
    });
    if (!driver) {
      return res.status(400).json({ error: 'Assigned driver is not available' });
    }
    assignedDriverObjectId = driver._id as Types.ObjectId;
  }

  // Medical needs default from the resident's profile when not supplied.
  let needs: TransportMedicalNeeds;
  if (medicalNeeds === undefined || medicalNeeds === null) {
    const profileNeeds = resident.residentProfile?.medicalNeeds;
    if (!profileNeeds) {
      return res.status(400).json({ error: 'medicalNeeds is required' });
    }
    needs = {
      wheelchair: profileNeeds.wheelchair,
      oxygen: profileNeeds.oxygen,
      ambulatoryStatus: profileNeeds.ambulatoryStatus,
      specialInstructions: '',
    };
  } else {
    const built = buildMedicalNeeds(medicalNeeds);
    if ('error' in built) {
      return res.status(400).json({ error: built.error });
    }
    needs = built.needs;
  }

  // Workflow by role (DECISIONS.md):
  // - Resident-created requests enter as `pending_approval` with no approver — a
  //   staff member approves them later (transport-005).
  // - Staff-created requests are auto-approved: approvedBy is the creator; status
  //   is `scheduled` when a driver or outside agency handles the trip, otherwise
  //   `approved` (awaiting driver assignment).
  const creatorObjectId = new Types.ObjectId(creatorId);
  let status: TransportStatus;
  let approvedBy: Types.ObjectId | undefined;
  if (isResident) {
    status = 'pending_approval';
    approvedBy = undefined;
  } else {
    const isScheduled = Boolean(assignedDriverObjectId) || outsideAgencyValue;
    status = isScheduled ? 'scheduled' : 'approved';
    approvedBy = creatorObjectId;
  }

  const transport = await Transport.create({
    facilityId: facilityObjectId,
    residentId: resident._id,
    transportTypeId: transportType._id,
    date: date.trim(),
    time: time.trim(),
    pickupLocation: pickupLocation.trim(),
    dropoffLocation: dropoffLocation.trim(),
    returnNeeded,
    returnTime: returnTimeValue,
    assignedDriverId: assignedDriverObjectId,
    outsideAgency: outsideAgencyValue,
    medicalNeeds: needs,
    notes: typeof notes === 'string' ? notes.trim() : undefined,
    status,
    createdBy: creatorObjectId,
    approvedBy,
  });

  // Notify the facility's admins/case managers that a request was created
  // (notif-002). Best-effort: a notification failure never fails the create.
  await notifyTransportCreated(req, transport);

  return res.status(201).json(toTransportResponse(transport));
}

/**
 * A lean transport whose reference fields have been populated with `{ _id, name }`
 * (or left absent). The base scalar fields keep their stored types.
 */
type PopulatedLeanTransport = Omit<
  TransportAttributes,
  'residentId' | 'transportTypeId' | 'assignedDriverId'
> & {
  _id: Types.ObjectId;
  residentId: unknown;
  transportTypeId: unknown;
  assignedDriverId?: unknown;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Shapes a populated, lean transport into the list-API projection. Alongside the
 * scalar id fields (so `residentId` etc. remain the ids), each reference also
 * carries a populated `{ _id, name }` object — `resident`, `transportType`, and
 * `assignedDriver` (null when no driver is assigned).
 */
function toTransportListEntry(transport: PopulatedLeanTransport): Record<string, unknown> {
  const needs = transport.medicalNeeds;
  return {
    _id: String(transport._id),
    facilityId: String(transport.facilityId),
    residentId: refId(transport.residentId),
    resident: refNameObject(transport.residentId),
    transportTypeId: refId(transport.transportTypeId),
    transportType: refNameObject(transport.transportTypeId),
    assignedDriverId: refId(transport.assignedDriverId),
    assignedDriver: refNameObject(transport.assignedDriverId),
    date: transport.date,
    time: transport.time,
    pickupLocation: transport.pickupLocation,
    dropoffLocation: transport.dropoffLocation,
    returnNeeded: transport.returnNeeded,
    returnTime: transport.returnTime,
    outsideAgency: transport.outsideAgency,
    medicalNeeds: {
      wheelchair: needs.wheelchair,
      oxygen: needs.oxygen,
      ambulatoryStatus: needs.ambulatoryStatus,
      specialInstructions: needs.specialInstructions,
    },
    notes: transport.notes,
    status: transport.status,
    createdBy: String(transport.createdBy),
    approvedBy: transport.approvedBy ? String(transport.approvedBy) : undefined,
    rejectionReason: transport.rejectionReason,
    createdAt: transport.createdAt,
    updatedAt: transport.updatedAt,
  };
}

/**
 * GET /api/transports
 *
 * Returns transport requests scoped by role (transport-003):
 *
 * - `admin` / `case_manager` see every request in their own facility.
 * - `resident` sees only their own requests (`residentId` forced to their id) —
 *   they cannot view another resident's transports.
 *
 * The list is always facility-scoped from the authenticated token (never the
 * request body); the global super_admin has no facilityId and cannot read
 * facility-internal data → 403.
 *
 * Optional filters, all applied server-side:
 * - `?status=` — exact transport status (an unknown value simply matches nothing).
 * - `?fromDate=` / `?toDate=` — inclusive date range. Dates are stored as
 *   `YYYY-MM-DD` strings, so a lexicographic `$gte`/`$lte` compares correctly.
 *
 * Each entry carries the scalar reference ids plus the populated resident name,
 * transport type name, and assigned driver name (null when unassigned).
 */
export async function listTransports(req: Request, res: Response): Promise<Response> {
  const facilityId = req.user?.facilityId;
  const userId = req.user?.userId;
  if (!facilityId || !userId) {
    return res.status(403).json({ error: 'Access denied' });
  }
  const isResident = req.user?.role === 'resident';

  // Base scope: this facility, and — for a resident — only their own requests.
  const filter: Record<string, unknown> = {
    facilityId: new Types.ObjectId(facilityId),
  };
  if (isResident) {
    filter.residentId = new Types.ObjectId(userId);
  }

  // Status filter: only accept a plain string (guards against query-object
  // injection). An unknown status matches nothing via the enum, yielding [].
  const { status, fromDate, toDate } = req.query;
  if (typeof status === 'string' && status.trim().length > 0) {
    filter.status = status.trim();
  }

  // Inclusive date range over the stored YYYY-MM-DD strings.
  const dateFilter: Record<string, string> = {};
  if (typeof fromDate === 'string' && fromDate.trim().length > 0) {
    dateFilter.$gte = fromDate.trim();
  }
  if (typeof toDate === 'string' && toDate.trim().length > 0) {
    dateFilter.$lte = toDate.trim();
  }
  if (Object.keys(dateFilter).length > 0) {
    filter.date = dateFilter;
  }

  const transports = (await Transport.find(filter)
    .populate('residentId', 'name')
    .populate('transportTypeId', 'name')
    .populate('assignedDriverId', 'name')
    .sort({ date: 1, time: 1 })
    .lean()) as unknown as PopulatedLeanTransport[];

  return res.status(200).json(transports.map(toTransportListEntry));
}

/**
 * Formats a Date as a local `YYYY-MM-DD` string — the same shape transports are
 * stored in. Used to default the driver schedule to "today" when no date is given.
 */
function todayDateString(now: Date = new Date()): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * GET /api/transports/driver/my-schedule?date=YYYY-MM-DD
 *
 * Returns the transports assigned to the logged-in driver for a single day
 * (driver-001). The route's authorize guard admits only `driver` — staff and the
 * global super_admin are refused (403 in middleware).
 *
 * The list is scoped three ways, so a driver only ever sees their own trips in
 * their own facility:
 *  - `facilityId` from the authenticated token (never the request) — no
 *    cross-facility leak;
 *  - `assignedDriverId` forced to the logged-in driver's id — they cannot see
 *    another driver's schedule;
 *  - `date` equal to the `?date=` query value, or today (server-local) when it is
 *    omitted. Dates are stored as `YYYY-MM-DD` strings, so this is an exact match.
 *
 * Entries are sorted by `time` ascending and carry the populated resident and
 * transport type names alongside the trip details (time, pickup, drop-off,
 * medical needs, status, notes).
 */
export async function driverSchedule(req: Request, res: Response): Promise<Response> {
  const facilityId = req.user?.facilityId;
  const userId = req.user?.userId;
  if (!facilityId || !userId) {
    return res.status(403).json({ error: 'Access denied' });
  }

  // Default to today (server-local) when no date is supplied; a plain-string query
  // value is used as-is (guards against query-object injection).
  const { date } = req.query;
  const targetDate =
    typeof date === 'string' && date.trim().length > 0 ? date.trim() : todayDateString();

  const transports = (await Transport.find({
    facilityId: new Types.ObjectId(facilityId),
    assignedDriverId: new Types.ObjectId(userId),
    date: targetDate,
  })
    .populate('residentId', 'name')
    .populate('transportTypeId', 'name')
    .sort({ time: 1 })
    .lean()) as unknown as PopulatedLeanTransport[];

  return res.status(200).json(transports.map(toTransportListEntry));
}

/**
 * A resident populated with their name and medical/lodging profile, via
 * `.populate('residentId', 'name residentProfile')`. `passwordHash` is never
 * selected, so it cannot leak.
 */
interface PopulatedResident {
  _id: Types.ObjectId | string;
  name: string;
  residentProfile?: ResidentProfile;
}

/**
 * Shapes a populated resident ref into the detail-API projection: the resident's
 * name plus their profile fields (dob, room, admission date, medical needs,
 * emergency contact). Returns null when the ref is absent/unpopulated.
 */
function residentDetailObject(ref: unknown): Record<string, unknown> | null {
  if (
    ref &&
    typeof ref === 'object' &&
    '_id' in (ref as Record<string, unknown>) &&
    'name' in (ref as Record<string, unknown>)
  ) {
    const resident = ref as PopulatedResident;
    const profile = resident.residentProfile;
    return {
      _id: String(resident._id),
      name: resident.name,
      dob: profile?.dob,
      roomNumber: profile?.roomNumber,
      admissionDate: profile?.admissionDate,
      medicalNeeds: profile?.medicalNeeds,
      emergencyContact: profile?.emergencyContact,
    };
  }
  return null;
}

/**
 * A lean transport with every reference populated: the resident with their
 * profile, and the transport type, driver, creator, and approver each with their
 * `{ _id, name }`. The base scalar fields keep their stored types.
 */
type PopulatedDetailTransport = Omit<
  TransportAttributes,
  'residentId' | 'transportTypeId' | 'assignedDriverId' | 'createdBy' | 'approvedBy'
> & {
  _id: Types.ObjectId;
  residentId: unknown;
  transportTypeId: unknown;
  assignedDriverId?: unknown;
  createdBy: unknown;
  approvedBy?: unknown;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Shapes a fully populated transport into the detail-API projection. The scalar
 * id fields are retained (`residentId`, `transportTypeId`, `assignedDriverId`)
 * alongside the populated objects: `resident` (name + profile), `transportType`
 * and `assignedDriver` (`{ _id, name }`, null when unassigned), and `createdBy`
 * / `approvedBy` (`{ _id, name }`, approvedBy null until a request is approved).
 */
function toTransportDetail(transport: PopulatedDetailTransport): Record<string, unknown> {
  const needs = transport.medicalNeeds;
  return {
    _id: String(transport._id),
    facilityId: String(transport.facilityId),
    residentId: refId(transport.residentId),
    resident: residentDetailObject(transport.residentId),
    transportTypeId: refId(transport.transportTypeId),
    transportType: refNameObject(transport.transportTypeId),
    date: transport.date,
    time: transport.time,
    pickupLocation: transport.pickupLocation,
    dropoffLocation: transport.dropoffLocation,
    returnNeeded: transport.returnNeeded,
    returnTime: transport.returnTime,
    assignedDriverId: refId(transport.assignedDriverId),
    assignedDriver: refNameObject(transport.assignedDriverId),
    outsideAgency: transport.outsideAgency,
    medicalNeeds: {
      wheelchair: needs.wheelchair,
      oxygen: needs.oxygen,
      ambulatoryStatus: needs.ambulatoryStatus,
      specialInstructions: needs.specialInstructions,
    },
    notes: transport.notes,
    status: transport.status,
    createdBy: refNameObject(transport.createdBy),
    approvedBy: refNameObject(transport.approvedBy),
    rejectionReason: transport.rejectionReason,
    createdAt: transport.createdAt,
    updatedAt: transport.updatedAt,
  };
}

/**
 * GET /api/transports/:id
 *
 * Returns a single transport request with every reference populated (transport-004):
 * the resident's name + profile, the transport type name, the assigned driver
 * name, and the creator/approver names.
 *
 * The lookup is always facility-scoped from the authenticated token (never the
 * request), so a request belonging to another facility is invisible → 404. The
 * global super_admin has no facilityId and cannot read facility-internal data → 403.
 * A `resident` may only view their own requests — the query is additionally scoped
 * to their id, so another resident's (or a non-existent) request → 404.
 *
 * An id that is not a well-formed ObjectId is treated as not found → 404.
 */
export async function getTransport(req: Request, res: Response): Promise<Response> {
  const facilityId = req.user?.facilityId;
  const userId = req.user?.userId;
  if (!facilityId || !userId) {
    return res.status(403).json({ error: 'Access denied' });
  }
  const isResident = req.user?.role === 'resident';

  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  // Facility scope (no cross-facility leak) and, for a resident, own-request scope.
  const filter: Record<string, unknown> = {
    _id: id,
    facilityId: new Types.ObjectId(facilityId),
  };
  if (isResident) {
    filter.residentId = new Types.ObjectId(userId);
  }

  const transport = (await Transport.findOne(filter)
    .populate('residentId', 'name residentProfile')
    .populate('transportTypeId', 'name')
    .populate('assignedDriverId', 'name')
    .populate('createdBy', 'name')
    .populate('approvedBy', 'name')
    .lean()) as unknown as PopulatedDetailTransport | null;

  if (!transport) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  return res.status(200).json(toTransportDetail(transport));
}

/**
 * PUT /api/transports/:id/approve
 *
 * Approves a pending resident-created request (transport-005). The route's
 * authorize guard admits only `admin` and `case_manager` — a resident cannot
 * approve their own request (403 in middleware). The lookup is facility-scoped
 * from the authenticated token (never the request), so a request in another
 * facility is invisible → 404; the global super_admin has no facilityId and
 * cannot touch facility-internal data → 403.
 *
 * - Only a request currently in `pending_approval` may be approved; approving a
 *   request in any other status → 400 { error: 'Request is not pending approval' }.
 * - When `assignedDriverId` is supplied in the body it must be an active,
 *   available in-house driver of this facility (hard constraint: only available
 *   drivers are assignable); the request becomes `scheduled` with that driver
 *   set. An invalid/unavailable driver → 400.
 * - When no driver is supplied the request becomes `approved` (awaiting a driver).
 * - `approvedBy` is set to the approving user in both cases.
 * - Returns 200 with the updated transport.
 */
export async function approveTransport(req: Request, res: Response): Promise<Response> {
  const facilityId = req.user?.facilityId;
  const userId = req.user?.userId;
  if (!facilityId || !userId) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  const facilityObjectId = new Types.ObjectId(facilityId);

  // Facility scope — a request in another facility is invisible (no cross-facility leak).
  const transport = await Transport.findOne({ _id: id, facilityId: facilityObjectId });
  if (!transport) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  // Only a pending request may be approved; any other status is a no-op → 400.
  if (transport.status !== 'pending_approval') {
    return res.status(400).json({ error: 'Request is not pending approval' });
  }

  // Optional driver: when supplied, it must be an active, available in-house
  // driver of this facility. Assigning one schedules the trip; otherwise the
  // request is approved and awaits a driver.
  const { assignedDriverId } = req.body ?? {};
  if (assignedDriverId !== undefined && assignedDriverId !== null && assignedDriverId !== '') {
    if (!isValidObjectId(assignedDriverId)) {
      return res.status(400).json({ error: 'assignedDriverId is invalid' });
    }
    const driver = await User.findOne({
      _id: assignedDriverId,
      facilityId: facilityObjectId,
      role: 'driver',
      status: 'active',
      'driverProfile.isAvailable': true,
    });
    if (!driver) {
      return res.status(400).json({ error: 'Assigned driver is not available' });
    }
    transport.assignedDriverId = driver._id as Types.ObjectId;
    transport.status = 'scheduled';
  } else {
    transport.status = 'approved';
  }

  transport.approvedBy = new Types.ObjectId(userId);
  await transport.save();

  // Notify the resident their request was approved; when the approval also
  // assigned a driver, notify that driver too (notif-002).
  await notifyTransportApproved(req, transport, userId);
  if (transport.assignedDriverId) {
    await notifyTransportAssigned(req, transport, userId);
  }

  return res.status(200).json(toTransportResponse(transport));
}

/**
 * PUT /api/transports/:id/reject
 *
 * Rejects a pending resident-created request (transport-006). The route's
 * authorize guard admits only `admin` and `case_manager` — a resident cannot
 * reject a request (403 in middleware). The lookup is facility-scoped from the
 * authenticated token (never the request), so a request in another facility is
 * invisible → 404; the global super_admin has no facilityId and cannot touch
 * facility-internal data → 403.
 *
 * - `rejectionReason` is mandatory: a missing or blank value → 400
 *   { error: 'Rejection reason is required' }.
 * - Only a request currently in `pending_approval` may be rejected; rejecting a
 *   request in any other status → 400 { error: 'Request is not pending approval' }.
 * - On success the status becomes `rejected` and the trimmed reason is stored so
 *   the resident can see why their request was declined; returns 200 with the
 *   updated transport.
 */
export async function rejectTransport(req: Request, res: Response): Promise<Response> {
  const facilityId = req.user?.facilityId;
  const userId = req.user?.userId;
  if (!facilityId || !userId) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  // A reason is mandatory — an empty string or missing field is rejected before
  // any state change so the resident always learns why a request was declined.
  const { rejectionReason } = req.body ?? {};
  if (!isNonBlankString(rejectionReason)) {
    return res.status(400).json({ error: 'Rejection reason is required' });
  }

  const facilityObjectId = new Types.ObjectId(facilityId);

  // Facility scope — a request in another facility is invisible (no cross-facility leak).
  const transport = await Transport.findOne({ _id: id, facilityId: facilityObjectId });
  if (!transport) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  // Only a pending request may be rejected; any other status is a no-op → 400.
  if (transport.status !== 'pending_approval') {
    return res.status(400).json({ error: 'Request is not pending approval' });
  }

  transport.status = 'rejected';
  transport.rejectionReason = rejectionReason.trim();
  await transport.save();

  // Notify the resident their request was rejected, including the reason (notif-002).
  await notifyTransportRejected(req, transport, userId);

  return res.status(200).json(toTransportResponse(transport));
}

/**
 * PUT /api/transports/:id/cancel
 *
 * Cancels a transport request (transport-007). The route's authorize guard admits
 * `admin`, `case_manager`, and `resident`; the caller's role sets which requests
 * they may cancel. The lookup is facility-scoped from the authenticated token
 * (never the request), so a request in another facility is invisible → 404; the
 * global super_admin has no facilityId and cannot touch facility-internal data → 403.
 *
 * - A `resident` may only cancel their own requests — the query is additionally
 *   scoped to their id, so another resident's (or a non-existent) request → 404 —
 *   and only while the request is in `pending_approval` or `approved`; cancelling
 *   their own request in any other status → 403
 *   { error: 'Residents can only cancel pending or approved requests' }.
 * - Staff (`admin`/`case_manager`) may cancel any request that is not already
 *   `completed` or `cancelled`. Cancelling a completed request → 400
 *   { error: 'Cannot cancel a completed request' }; cancelling an already-cancelled
 *   request → 400 { error: 'Request is already cancelled' }.
 * - On success the status becomes `cancelled`; returns 200 with the updated transport.
 */
export async function cancelTransport(req: Request, res: Response): Promise<Response> {
  const facilityId = req.user?.facilityId;
  const userId = req.user?.userId;
  if (!facilityId || !userId) {
    return res.status(403).json({ error: 'Access denied' });
  }
  const isResident = req.user?.role === 'resident';

  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  // Facility scope — a request in another facility is invisible (no cross-facility
  // leak). A resident is additionally scoped to their own requests, so another
  // resident's request is invisible → 404.
  const filter: Record<string, unknown> = {
    _id: id,
    facilityId: new Types.ObjectId(facilityId),
  };
  if (isResident) {
    filter.residentId = new Types.ObjectId(userId);
  }

  const transport = await Transport.findOne(filter);
  if (!transport) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  // Role-specific cancellation rules. A resident may only cancel a request that is
  // still awaiting or freshly approved; staff may cancel anything that has not
  // already reached a terminal state (completed/cancelled).
  if (isResident) {
    if (transport.status !== 'pending_approval' && transport.status !== 'approved') {
      return res
        .status(403)
        .json({ error: 'Residents can only cancel pending or approved requests' });
    }
  } else {
    if (transport.status === 'completed') {
      return res.status(400).json({ error: 'Cannot cancel a completed request' });
    }
    if (transport.status === 'cancelled') {
      return res.status(400).json({ error: 'Request is already cancelled' });
    }
  }

  transport.status = 'cancelled';
  await transport.save();

  // Notify all relevant parties (staff, resident, assigned driver) of the
  // cancellation, excluding whoever performed it (notif-002).
  await notifyTransportCancelled(req, transport, userId);

  return res.status(200).json(toTransportResponse(transport));
}

/**
 * PUT /api/transports/:id
 *
 * Edits a transport request (transport-008). The route's authorize guard admits
 * only `admin` and `case_manager` — a `resident` or `driver` cannot edit a
 * request (403 in middleware). The lookup is facility-scoped from the
 * authenticated token (never the request), so a request in another facility is
 * invisible → 404; the global super_admin has no facilityId and cannot touch
 * facility-internal data → 403.
 *
 * Only a request that is neither `completed` nor `cancelled` may be edited;
 * editing one in either terminal state → 400
 * { error: 'Cannot edit completed or cancelled requests' }.
 *
 * The editable fields are `date`, `time`, `pickupLocation`, `dropoffLocation`,
 * `returnNeeded`, `returnTime`, `transportTypeId`, `assignedDriverId`,
 * `outsideAgency`, `medicalNeeds`, and `notes`. Every field is optional — only the
 * supplied ones change (a partial update) — and each is validated exactly as on
 * create:
 * - a changed `date`/`time` must still resolve to a moment in the future
 *   (advance-booking only — DECISIONS.md) → 400 otherwise;
 * - `transportTypeId` must be an active type of this facility → 404 otherwise;
 * - `assignedDriverId`, when non-empty, must be an active, available in-house
 *   driver of this facility (hard constraint) → 400 otherwise; an empty value
 *   (null/'') unassigns the driver;
 * - `medicalNeeds`, when supplied, is fully validated.
 *
 * Driver assignment / reassignment (transport-009):
 * - Assigning a driver to an `approved` request auto-transitions it to `scheduled`;
 *   the same promotion applies when the trip is handed to an outside agency.
 * - Setting `outsideAgency` to true clears any in-house `assignedDriverId` (an
 *   external agency handles the trip).
 * - Driver arrangements are frozen once the trip is `in_progress`: a request in
 *   that status may not have its driver (re)assigned nor its outside-agency flag
 *   changed → 400 { error: 'Cannot reassign a driver once transport is in progress' }.
 *   Reassignment is only allowed before `in_progress`.
 *
 * Returns 200 with the updated transport.
 */
export async function updateTransport(req: Request, res: Response): Promise<Response> {
  const facilityId = req.user?.facilityId;
  const userId = req.user?.userId;
  if (!facilityId || !userId) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  const facilityObjectId = new Types.ObjectId(facilityId);

  // Facility scope — a request in another facility is invisible (no cross-facility leak).
  const transport = await Transport.findOne({ _id: id, facilityId: facilityObjectId });
  if (!transport) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  // Terminal requests are frozen — a completed or cancelled trip cannot be edited.
  if (transport.status === 'completed' || transport.status === 'cancelled') {
    return res.status(400).json({ error: 'Cannot edit completed or cancelled requests' });
  }

  const {
    date,
    time,
    pickupLocation,
    dropoffLocation,
    returnNeeded,
    returnTime,
    transportTypeId,
    assignedDriverId,
    outsideAgency,
    medicalNeeds,
    notes,
  } = req.body ?? {};

  // Driver arrangements are frozen once the trip is underway: an in_progress
  // request may not have its driver (re)assigned nor its outside-agency flag
  // changed — reassignment is only allowed before 'in_progress' (transport-009).
  // Other fields remain editable, so this only fires when the request would
  // actually change the driver arrangement (the edit form re-sends the current
  // driver/outsideAgency values unchanged when only other fields are edited).
  if (transport.status === 'in_progress') {
    let requestedDriverId: string | undefined;
    if (assignedDriverId === undefined) {
      requestedDriverId = transport.assignedDriverId?.toString();
    } else if (assignedDriverId === null || assignedDriverId === '') {
      requestedDriverId = undefined;
    } else {
      requestedDriverId = String(assignedDriverId);
    }
    const requestedOutside = outsideAgency === undefined ? transport.outsideAgency : outsideAgency;
    const driverChanged = requestedDriverId !== transport.assignedDriverId?.toString();
    const outsideChanged = requestedOutside !== transport.outsideAgency;
    if (driverChanged || outsideChanged) {
      return res
        .status(400)
        .json({ error: 'Cannot reassign a driver once transport is in progress' });
    }
  }

  // Validate every supplied scalar first; nothing is mutated until all checks pass.
  if (date !== undefined && !isNonBlankString(date)) {
    return res.status(400).json({ error: 'date is required' });
  }
  if (time !== undefined && !isTimeString(time)) {
    return res.status(400).json({ error: 'time must be a HH:MM value' });
  }
  if (pickupLocation !== undefined && !isNonBlankString(pickupLocation)) {
    return res.status(400).json({ error: 'pickupLocation is required' });
  }
  if (dropoffLocation !== undefined && !isNonBlankString(dropoffLocation)) {
    return res.status(400).json({ error: 'dropoffLocation is required' });
  }
  if (returnNeeded !== undefined && typeof returnNeeded !== 'boolean') {
    return res.status(400).json({ error: 'returnNeeded must be a boolean' });
  }
  if (
    returnTime !== undefined &&
    returnTime !== null &&
    returnTime !== '' &&
    !isTimeString(returnTime)
  ) {
    return res.status(400).json({ error: 'returnTime must be a HH:MM value' });
  }
  if (outsideAgency !== undefined && typeof outsideAgency !== 'boolean') {
    return res.status(400).json({ error: 'outsideAgency must be a boolean' });
  }
  if (notes !== undefined && typeof notes !== 'string') {
    return res.status(400).json({ error: 'notes must be a string' });
  }

  // A changed date or time must still resolve to a future moment. The effective
  // instant uses the supplied value where given, otherwise the stored one.
  if (date !== undefined || time !== undefined) {
    const effectiveDate = (date !== undefined ? date : transport.date).trim();
    const effectiveTime = (time !== undefined ? time : transport.time).trim();
    const scheduledAt = new Date(`${effectiveDate}T${effectiveTime}:00`);
    if (Number.isNaN(scheduledAt.getTime())) {
      return res.status(400).json({ error: 'date and time must form a valid date' });
    }
    if (scheduledAt.getTime() <= Date.now()) {
      return res.status(400).json({ error: 'Transport date must be in the future' });
    }
  }

  // Transport type: when changed, it must be an active type of this facility.
  if (transportTypeId !== undefined) {
    if (!isValidObjectId(transportTypeId)) {
      return res.status(400).json({ error: 'transportTypeId is required' });
    }
    const transportType = await TransportType.findOne({
      _id: transportTypeId,
      facilityId: facilityObjectId,
      status: 'active',
    });
    if (!transportType) {
      return res.status(404).json({ error: 'Transport type not found' });
    }
    transport.transportTypeId = transportType._id as Types.ObjectId;
  }

  // Driver: a non-empty value must be an active, available in-house driver of this
  // facility; an empty value (null/'') unassigns. Track whether a driver becomes
  // assigned so an approved request can auto-transition to scheduled below.
  let driverAssignedNow = false;
  if (assignedDriverId !== undefined) {
    if (assignedDriverId === null || assignedDriverId === '') {
      transport.assignedDriverId = undefined;
    } else if (!isValidObjectId(assignedDriverId)) {
      return res.status(400).json({ error: 'assignedDriverId is invalid' });
    } else {
      const driver = await User.findOne({
        _id: assignedDriverId,
        facilityId: facilityObjectId,
        role: 'driver',
        status: 'active',
        'driverProfile.isAvailable': true,
      });
      if (!driver) {
        return res.status(400).json({ error: 'Assigned driver is not available' });
      }
      transport.assignedDriverId = driver._id as Types.ObjectId;
      driverAssignedNow = true;
    }
  }

  // Medical needs: fully validated when supplied.
  if (medicalNeeds !== undefined) {
    const built = buildMedicalNeeds(medicalNeeds);
    if ('error' in built) {
      return res.status(400).json({ error: built.error });
    }
    transport.medicalNeeds = built.needs;
  }

  // Apply the remaining scalar edits.
  if (date !== undefined) {
    transport.date = date.trim();
  }
  if (time !== undefined) {
    transport.time = time.trim();
  }
  if (pickupLocation !== undefined) {
    transport.pickupLocation = pickupLocation.trim();
  }
  if (dropoffLocation !== undefined) {
    transport.dropoffLocation = dropoffLocation.trim();
  }
  // Handing the trip to an outside agency clears any in-house driver assignment
  // (transport-009: setting outsideAgency to true clears assignedDriverId). Track
  // whether it was enabled so an approved request can be promoted to scheduled below.
  let outsideAgencyEnabled = false;
  if (outsideAgency !== undefined) {
    transport.outsideAgency = outsideAgency;
    if (outsideAgency === true) {
      transport.assignedDriverId = undefined;
      driverAssignedNow = false;
      outsideAgencyEnabled = true;
    }
  }
  if (notes !== undefined) {
    transport.notes = notes.trim();
  }

  // Return trip: applying returnNeeded first, then reconcile the return time — a
  // trip with no return carries no return time; otherwise a supplied time is set
  // (an empty value clears it) and an unspecified one is left untouched.
  if (returnNeeded !== undefined) {
    transport.returnNeeded = returnNeeded;
  }
  if (!transport.returnNeeded) {
    transport.returnTime = undefined;
  } else if (returnTime !== undefined) {
    transport.returnTime = isTimeString(returnTime) ? returnTime.trim() : undefined;
  }

  // Assigning a driver — or handing the trip to an outside agency — promotes an
  // approved request to scheduled (transport-009 Notes: approved + driver = scheduled).
  if ((driverAssignedNow || outsideAgencyEnabled) && transport.status === 'approved') {
    transport.status = 'scheduled';
  }

  await transport.save();

  // Notify a newly assigned driver they have a transport (notif-002:
  // transport:assigned). Only fires when this edit actually assigned a driver.
  if (driverAssignedNow) {
    await notifyTransportAssigned(req, transport, userId);
  }

  return res.status(200).json(toTransportResponse(transport));
}

/**
 * PUT /api/transports/:id/status
 *
 * The assigned driver advances a trip through its lifecycle (driver-002). The
 * route's authorize guard admits only `driver` — staff, residents, and the
 * global super_admin are refused (403 in middleware). The lookup is
 * facility-scoped from the authenticated token (never the request), so a request
 * in another facility is invisible → 404; the global super_admin has no
 * facilityId and cannot touch facility-internal data → 403.
 *
 * - `status` must be `in_progress` or `completed`; any other value — including
 *   `cancelled` (drivers cannot cancel) — is an invalid transition → 400
 *   { error: 'Invalid status transition' }.
 * - Only the driver assigned to the trip may update it; another driver → 403
 *   { error: 'Not assigned to this transport' }.
 * - The only allowed moves are `scheduled → in_progress` and `in_progress →
 *   completed`; any other move (e.g. from `completed`) → 400
 *   { error: 'Invalid status transition' }.
 * - On success the status is updated; returns 200 with the updated transport.
 */
export async function updateTransportStatus(req: Request, res: Response): Promise<Response> {
  const facilityId = req.user?.facilityId;
  const userId = req.user?.userId;
  if (!facilityId || !userId) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const { id } = req.params;
  if (!isValidObjectId(id)) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  // A driver may only move a trip to in_progress or completed; any other target
  // (including cancelled — drivers cannot cancel) is an invalid transition.
  const { status } = req.body ?? {};
  if (status !== 'in_progress' && status !== 'completed') {
    return res.status(400).json({ error: 'Invalid status transition' });
  }

  const facilityObjectId = new Types.ObjectId(facilityId);

  // Facility scope — a request in another facility is invisible (no cross-facility leak).
  const transport = await Transport.findOne({ _id: id, facilityId: facilityObjectId });
  if (!transport) {
    return res.status(404).json({ error: 'Transport not found' });
  }

  // Only the assigned driver may advance the trip — another driver is refused.
  if (transport.assignedDriverId?.toString() !== userId) {
    return res.status(403).json({ error: 'Not assigned to this transport' });
  }

  // Allowed lifecycle: scheduled → in_progress → completed. To set in_progress the
  // trip must currently be scheduled; to set completed it must be in_progress. Any
  // other move (e.g. re-starting a completed trip) is rejected.
  const requiredCurrent: TransportStatus = status === 'in_progress' ? 'scheduled' : 'in_progress';
  if (transport.status !== requiredCurrent) {
    return res.status(400).json({ error: 'Invalid status transition' });
  }

  transport.status = status;
  await transport.save();

  // Notify all relevant parties (staff + resident) of the status change,
  // excluding the acting driver (notif-002: transport:status_changed).
  await notifyTransportStatusChanged(req, transport, userId);

  return res.status(200).json(toTransportResponse(transport));
}
