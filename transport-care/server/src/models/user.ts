import mongoose, { type Document, type Model, Schema, type Types } from 'mongoose';

/**
 * The roles a user account can hold. `super_admin` operates outside any
 * facility; every other role is scoped to a single facility via `facilityId`.
 */
export const USER_ROLES = [
  'super_admin',
  'admin',
  'case_manager',
  'driver',
  'resident',
] as const;

export type UserRole = (typeof USER_ROLES)[number];

/** Account lifecycle status. Deactivated accounts cannot log in. */
export const USER_STATUSES = ['active', 'inactive'] as const;

export type UserStatus = (typeof USER_STATUSES)[number];

/**
 * Driver-only profile. Present only on `driver` accounts; `isAvailable` defaults
 * to true on creation so a new driver surfaces in driver-selection dropdowns
 * (hard constraint: only `driverProfile.isAvailable === true` drivers appear).
 */
export interface DriverProfile {
  isAvailable: boolean;
}

export interface UserAttributes {
  username: string;
  passwordHash: string;
  role: UserRole;
  name: string;
  /** Free-form contact detail (email/phone) captured for staff accounts. */
  contactInfo?: string;
  /** Facility the user belongs to. Absent for super_admin (global scope). */
  facilityId?: Types.ObjectId;
  status: UserStatus;
  /** Availability profile — set only for `driver` accounts. */
  driverProfile?: DriverProfile;
}

export interface UserDocument extends UserAttributes, Document {
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Embedded driver profile. `_id: false` keeps it a plain value object rather than
 * a nested document with its own id. Only attached to driver accounts.
 */
const driverProfileSchema = new Schema<DriverProfile>(
  {
    isAvailable: { type: Boolean, default: true },
  },
  { _id: false },
);

const userSchema = new Schema<UserDocument>(
  {
    username: { type: String, required: true, unique: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: USER_ROLES, required: true },
    name: { type: String, required: true, trim: true },
    contactInfo: { type: String, trim: true },
    // Super admins are global, so facilityId is optional at the schema level.
    // Facility-scoped roles set it when the account is created.
    facilityId: { type: Schema.Types.ObjectId, ref: 'Facility' },
    status: { type: String, enum: USER_STATUSES, default: 'active' },
    // Set only for driver accounts; absent for every other role.
    driverProfile: { type: driverProfileSchema, required: false },
  },
  { timestamps: true },
);

export const User: Model<UserDocument> =
  (mongoose.models.User as Model<UserDocument>) ??
  mongoose.model<UserDocument>('User', userSchema);
