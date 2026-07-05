import mongoose, { type Document, type Model, Schema, type Types } from 'mongoose';
import { AMBULATORY_STATUSES, type AmbulatoryStatus } from './user';

/**
 * Transport request lifecycle. A resident-created request enters as
 * `pending_approval`; staff-created requests are auto-approved (see DECISIONS.md)
 * and land as `scheduled` (a driver/outside agency is assigned) or `approved`
 * (awaiting a driver). Later features drive the remaining transitions
 * (approve/reject/cancel/assign), so the full set is modelled here up front.
 */
export const TRANSPORT_STATUSES = [
  'pending_approval',
  'approved',
  'scheduled',
  'in_progress',
  'completed',
  'cancelled',
  'rejected',
] as const;

export type TransportStatus = (typeof TRANSPORT_STATUSES)[number];

/**
 * A transport's medical needs. Mirrors the resident's medical profile but adds
 * `specialInstructions` — a per-trip free-text note (e.g. "bring oxygen tank").
 * When a request omits medicalNeeds, these default from the resident's profile.
 */
export interface TransportMedicalNeeds {
  wheelchair: boolean;
  oxygen: boolean;
  ambulatoryStatus: AmbulatoryStatus;
  specialInstructions: string;
}

export interface TransportAttributes {
  /** Facility this transport belongs to — every query is facility-scoped. */
  facilityId: Types.ObjectId;
  /** The resident being transported (role `resident`, same facility). */
  residentId: Types.ObjectId;
  /** The transport type category (active, same facility). */
  transportTypeId: Types.ObjectId;
  /** Trip date as sent (YYYY-MM-DD) and time (HH:MM), kept as the caller supplied. */
  date: string;
  time: string;
  pickupLocation: string;
  dropoffLocation: string;
  returnNeeded: boolean;
  /** Return time (HH:MM); present only when a return trip is needed. */
  returnTime?: string;
  /** Assigned in-house driver (role `driver`, available). Absent for outside agency. */
  assignedDriverId?: Types.ObjectId;
  /** True when an external agency (not an in-house driver) handles the trip. */
  outsideAgency: boolean;
  medicalNeeds: TransportMedicalNeeds;
  notes?: string;
  status: TransportStatus;
  /** The user who created the request (staff for auto-approved requests). */
  createdBy: Types.ObjectId;
  /** Who approved the request; set to the creator on staff auto-approval. */
  approvedBy?: Types.ObjectId;
  /**
   * Why a request was rejected (transport-006). Mandatory when a staff member
   * rejects a pending request; absent otherwise. Visible to the resident in the
   * transport detail so they know why their request was declined.
   */
  rejectionReason?: string;
}

export interface TransportDocument extends TransportAttributes, Document {
  createdAt: Date;
  updatedAt: Date;
}

/** Embedded medical-needs value object; `_id: false` keeps it a plain sub-object. */
const transportMedicalNeedsSchema = new Schema<TransportMedicalNeeds>(
  {
    wheelchair: { type: Boolean, required: true },
    oxygen: { type: Boolean, required: true },
    ambulatoryStatus: { type: String, enum: AMBULATORY_STATUSES, required: true },
    specialInstructions: { type: String, default: '', trim: true },
  },
  { _id: false },
);

const transportSchema = new Schema<TransportDocument>(
  {
    facilityId: { type: Schema.Types.ObjectId, ref: 'Facility', required: true },
    residentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    transportTypeId: { type: Schema.Types.ObjectId, ref: 'TransportType', required: true },
    date: { type: String, required: true },
    time: { type: String, required: true },
    pickupLocation: { type: String, required: true, trim: true },
    dropoffLocation: { type: String, required: true, trim: true },
    returnNeeded: { type: Boolean, required: true },
    returnTime: { type: String, trim: true },
    assignedDriverId: { type: Schema.Types.ObjectId, ref: 'User' },
    outsideAgency: { type: Boolean, default: false },
    medicalNeeds: { type: transportMedicalNeedsSchema, required: true },
    notes: { type: String, trim: true },
    status: { type: String, enum: TRANSPORT_STATUSES, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    rejectionReason: { type: String, trim: true },
  },
  { timestamps: true, versionKey: false },
);

export const Transport: Model<TransportDocument> =
  (mongoose.models.Transport as Model<TransportDocument>) ??
  mongoose.model<TransportDocument>('Transport', transportSchema);
