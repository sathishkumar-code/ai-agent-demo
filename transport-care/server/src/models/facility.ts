import mongoose, { type Document, type Model, Schema } from 'mongoose';

/** Facility lifecycle status. Deactivated facilities block their users' logins. */
export const FACILITY_STATUSES = ['active', 'inactive'] as const;

export type FacilityStatus = (typeof FACILITY_STATUSES)[number];

export interface FacilityAttributes {
  name: string;
  address: string;
  /** Optional contact phone. */
  phone?: string;
  status: FacilityStatus;
}

export interface FacilityDocument extends FacilityAttributes, Document {
  createdAt: Date;
  updatedAt: Date;
}

const facilitySchema = new Schema<FacilityDocument>(
  {
    name: { type: String, required: true, trim: true },
    address: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    status: { type: String, enum: FACILITY_STATUSES, default: 'active' },
  },
  // timestamps → createdAt/updatedAt; versionKey off so the response matches the
  // documented { _id, name, address, phone, status, createdAt, updatedAt } shape.
  { timestamps: true, versionKey: false },
);

export const Facility: Model<FacilityDocument> =
  (mongoose.models.Facility as Model<FacilityDocument>) ??
  mongoose.model<FacilityDocument>('Facility', facilitySchema);
