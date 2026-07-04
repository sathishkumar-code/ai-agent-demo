import { ApiError, apiFetch } from './api';

export type FacilityStatus = 'active' | 'inactive';

/** A facility as returned by the API. */
export interface Facility {
  _id: string;
  name: string;
  address: string;
  phone?: string;
  status: FacilityStatus;
  createdAt: string;
  updatedAt: string;
}

/** Fields the super_admin supplies when creating a facility. */
export interface FacilityInput {
  name: string;
  address: string;
  phone?: string;
}

/** Fields the super_admin may change when editing/deactivating a facility. */
export interface FacilityUpdate {
  name?: string;
  address?: string;
  phone?: string;
  status?: FacilityStatus;
}

/** Fields the super_admin supplies when creating a facility's first admin. */
export interface FacilityAdminInput {
  name: string;
  username: string;
  password: string;
}

/** The admin user returned after creation (password intentionally excluded). */
export interface FacilityAdmin {
  _id: string;
  name: string;
  username: string;
  role: 'admin';
  facilityId: string;
  status: FacilityStatus;
}

/**
 * GET /api/facilities — the super_admin's facility list. An optional `search`
 * string is sent as a `?search=` query param and filters facilities by name
 * (case-insensitive) on the server.
 */
export async function listFacilities(search?: string): Promise<Facility[]> {
  const query = search && search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
  const res = await apiFetch(`/api/facilities${query}`);
  const data = (await res.json().catch(() => [])) as Facility[] | { error?: string };

  if (!res.ok) {
    const message = (data as { error?: string }).error ?? 'Failed to load facilities.';
    throw new ApiError(res.status, message);
  }

  return Array.isArray(data) ? data : [];
}

/**
 * POST /api/facilities — creates a facility (super_admin only). Surfaces the
 * server's validation/authorization error message via ApiError so the form can
 * render it.
 */
export async function createFacility(input: FacilityInput): Promise<Facility> {
  const res = await apiFetch('/api/facilities', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

  const data = (await res.json().catch(() => ({}))) as Facility & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to create facility.');
  }

  return data;
}

/**
 * PUT /api/facilities/:id — edits a facility or flips its status (super_admin
 * only). Only the provided fields are changed. Surfaces the server's
 * validation/authorization error message via ApiError.
 */
export async function updateFacility(id: string, input: FacilityUpdate): Promise<Facility> {
  const res = await apiFetch(`/api/facilities/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

  const data = (await res.json().catch(() => ({}))) as Facility & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to update facility.');
  }

  return data;
}

/**
 * POST /api/facilities/:facilityId/admin — creates the facility's first admin
 * (super_admin only). Surfaces the server's validation/authorization/conflict
 * error message via ApiError so the form can render it.
 */
export async function createFacilityAdmin(
  facilityId: string,
  input: FacilityAdminInput,
): Promise<FacilityAdmin> {
  const res = await apiFetch(`/api/facilities/${facilityId}/admin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

  const data = (await res.json().catch(() => ({}))) as FacilityAdmin & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to create admin.');
  }

  return data;
}
