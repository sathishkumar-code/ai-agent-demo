import { ApiError, apiFetch } from './api';

/** Roles an admin may assign when creating a staff member. */
export type StaffRole = 'admin' | 'case_manager' | 'driver';

/** Fields the admin supplies when creating a staff member. */
export interface StaffInput {
  name: string;
  role: StaffRole;
  contactInfo: string;
  username: string;
  password: string;
}

/** A staff member as returned by the API (password intentionally excluded). */
export interface StaffMember {
  _id: string;
  name: string;
  username: string;
  role: StaffRole;
  contactInfo?: string;
  facilityId: string;
  status: 'active' | 'inactive';
  /** Present only for drivers. */
  driverProfile?: { isAvailable: boolean };
  createdAt: string;
  updatedAt: string;
}

/**
 * POST /api/staff — creates a staff member scoped to the admin's facility (admin
 * only). Surfaces the server's validation/authorization/conflict error message
 * via ApiError so the form can render it.
 */
export async function createStaff(input: StaffInput): Promise<StaffMember> {
  const res = await apiFetch('/api/staff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

  const data = (await res.json().catch(() => ({}))) as StaffMember & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to create staff member.');
  }

  return data;
}
