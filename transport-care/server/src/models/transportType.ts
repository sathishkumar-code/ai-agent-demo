import mongoose, { type Document, type Model, Schema, type Types } from 'mongoose';

/** Transport type lifecycle status. Deactivated types are hidden from dropdowns. */
export const TRANSPORT_TYPE_STATUSES = ['active', 'inactive'] as const;

export type TransportTypeStatus = (typeof TRANSPORT_TYPE_STATUSES)[number];

/**
 * Default transport type categories seeded for a facility when its first admin
 * is created (facility-004). Admins can later add, rename, or deactivate types
 * (ttype-001), but every facility starts with this baseline set.
 */
export const DEFAULT_TRANSPORT_TYPE_NAMES = [
  'Admission',
  'Physician Visit',
  'Bank Visit',
  'Family Function',
  'Discharge',
  'Other',
] as const;

export interface TransportTypeAttributes {
  name: string;
  /** Facility this type belongs to — every type is facility-scoped. */
  facilityId: Types.ObjectId;
  status: TransportTypeStatus;
}

export interface TransportTypeDocument extends TransportTypeAttributes, Document {
  createdAt: Date;
  updatedAt: Date;
}

const transportTypeSchema = new Schema<TransportTypeDocument>(
  {
    name: { type: String, required: true, trim: true },
    facilityId: { type: Schema.Types.ObjectId, ref: 'Facility', required: true },
    status: { type: String, enum: TRANSPORT_TYPE_STATUSES, default: 'active' },
  },
  { timestamps: true, versionKey: false },
);

export const TransportType: Model<TransportTypeDocument> =
  (mongoose.models.TransportType as Model<TransportTypeDocument>) ??
  mongoose.model<TransportTypeDocument>('TransportType', transportTypeSchema);

/**
 * Seeds the default transport type categories for a facility if none exist yet.
 * Idempotent and facility-scoped: it only inserts the defaults when the facility
 * has no transport types, so re-running (or an admin having already customised
 * the list) never produces duplicates.
 */
export async function seedDefaultTransportTypes(facilityId: Types.ObjectId): Promise<void> {
  const existing = await TransportType.exists({ facilityId });
  if (existing) {
    return;
  }

  await TransportType.insertMany(
    DEFAULT_TRANSPORT_TYPE_NAMES.map((name) => ({
      name,
      facilityId,
      status: 'active' as const,
    })),
  );
}
