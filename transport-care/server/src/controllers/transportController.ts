import { Types } from 'mongoose';
import type { Request, Response } from 'express';
import {
  AMBULATORY_STATUSES,
  User,
  type AmbulatoryStatus,
} from '../models/user';
import { TransportType } from '../models/transportType';
import {
  Transport,
  type TransportDocument,
  type TransportMedicalNeeds,
} from '../models/transport';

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
 * Creates a transport request (admin or case_manager only, enforced by the route's
 * authorize guard). Because a staff member is creating it, the request is
 * auto-approved: `approvedBy` is set to the creator and the status is `scheduled`
 * when a driver (or outside agency) is assigned, otherwise `approved` — the
 * staff-created auto-approve rule from DECISIONS.md (resident-created requests,
 * which start `pending_approval`, are transport-002).
 *
 * The transport is scoped to the acting staff member's own facility — the
 * facilityId is taken from the authenticated token, never the request body — and
 * every referenced entity (resident, transport type, driver) is looked up within
 * that facility, so there is no cross-facility leak.
 *
 * - `residentId`, `transportTypeId`, `date`, `time`, `pickupLocation`,
 *   `dropoffLocation`, `returnNeeded` are required; a missing/invalid value → 400.
 * - `date`+`time` must resolve to a moment in the future (DECISIONS.md) → 400.
 * - The resident must exist in the facility (role `resident`) → 404 otherwise.
 * - The transport type must exist and be active in the facility → 404 otherwise.
 * - `assignedDriverId` is optional; when given, the driver must be an active,
 *   available in-house driver in the facility (hard constraint) → 400 otherwise.
 * - `medicalNeeds` is optional; when omitted it defaults from the resident's
 *   profile (with empty specialInstructions). When supplied it is fully validated.
 * - Returns 201 with the created transport.
 */
export async function createTransport(req: Request, res: Response): Promise<Response> {
  // The acting staff member's facility scopes the transport. Facility-scoped
  // staff always carry a facilityId; its absence means a mis-scoped caller
  // (e.g. the global super_admin, who cannot access facility-internal data).
  const facilityId = req.user?.facilityId;
  const creatorId = req.user?.userId;
  if (!facilityId || !creatorId) {
    return res.status(403).json({ error: 'Access denied' });
  }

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

  if (!isValidObjectId(residentId)) {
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

  let outsideAgencyValue = false;
  if (outsideAgency !== undefined) {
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

  // Resident must belong to this facility (no cross-facility leak).
  const resident = await User.findOne({
    _id: residentId,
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
  // (hard constraint: only available drivers are assignable).
  let assignedDriverObjectId: Types.ObjectId | undefined;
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

  // Staff-created requests are auto-approved (DECISIONS.md): approvedBy is the
  // creator; status is `scheduled` when a driver or outside agency handles the
  // trip, otherwise `approved` (awaiting driver assignment).
  const creatorObjectId = new Types.ObjectId(creatorId);
  const isScheduled = Boolean(assignedDriverObjectId) || outsideAgencyValue;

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
    status: isScheduled ? 'scheduled' : 'approved',
    createdBy: creatorObjectId,
    approvedBy: creatorObjectId,
  });

  return res.status(201).json(toTransportResponse(transport));
}
