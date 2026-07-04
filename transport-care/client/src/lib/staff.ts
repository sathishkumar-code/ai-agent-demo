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

/** Optional filters for the staff roster (mirrors the server's ?search= / ?role=). */
export interface StaffListFilters {
  search?: string;
  role?: StaffRole;
}

/** Fields the admin may change when editing/deactivating a staff member. */
export interface StaffUpdate {
  name?: string;
  role?: StaffRole;
  contactInfo?: string;
  status?: 'active' | 'inactive';
}

/**
 * GET /api/staff — the admin's facility-scoped staff roster (admin only). Optional
 * `search` (name, case-insensitive) and `role` filters are sent as query params
 * and applied on the server. Surfaces the server's error message via ApiError.
 */
export async function listStaff(filters: StaffListFilters = {}): Promise<StaffMember[]> {
  const params = new URLSearchParams();
  if (filters.search && filters.search.trim()) params.set('search', filters.search.trim());
  if (filters.role) params.set('role', filters.role);
  const query = params.toString();

  const res = await apiFetch(`/api/staff${query ? `?${query}` : ''}`);
  const data = (await res.json().catch(() => [])) as StaffMember[] | { error?: string };

  if (!res.ok) {
    const message = (data as { error?: string }).error ?? 'Failed to load staff.';
    throw new ApiError(res.status, message);
  }

  return Array.isArray(data) ? data : [];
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

/**
 * PUT /api/staff/:id — edits a staff member or flips their status (admin only).
 * Only the provided fields are changed. Surfaces the server's
 * validation/authorization error message (e.g. "Cannot deactivate yourself")
 * via ApiError so the UI can render it.
 */
export async function updateStaff(id: string, input: StaffUpdate): Promise<StaffMember> {
  const res = await apiFetch(`/api/staff/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

  const data = (await res.json().catch(() => ({}))) as StaffMember & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to update staff member.');
  }

  return data;
}

/**
 * PATCH /api/staff/:id/availability — toggles a driver's availability (admin only,
 * driver role only). Returns the updated driver. Surfaces the server's error
 * message (e.g. "User is not a driver") via ApiError so the UI can render it.
 */
export async function setDriverAvailability(
  id: string,
  isAvailable: boolean,
): Promise<StaffMember> {
  const res = await apiFetch(`/api/staff/${id}/availability`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ isAvailable }),
  });

  const data = (await res.json().catch(() => ({}))) as StaffMember & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to update availability.');
  }

  return data;
}

/**
 * GET /api/staff/drivers/available — the admin's facility-scoped list of drivers
 * whose availability is on (admin only). This is the source for transport-request
 * driver dropdowns. Surfaces the server's error message via ApiError.
 */
export async function listAvailableDrivers(): Promise<StaffMember[]> {
  const res = await apiFetch('/api/staff/drivers/available');
  const data = (await res.json().catch(() => [])) as StaffMember[] | { error?: string };

  if (!res.ok) {
    const message = (data as { error?: string }).error ?? 'Failed to load available drivers.';
    throw new ApiError(res.status, message);
  }

  return Array.isArray(data) ? data : [];
}
