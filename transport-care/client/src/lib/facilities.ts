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

/**
 * GET /api/facilities — the super_admin's facility list. The searchable,
 * fully-populated listing lands in facility-002; for now this returns whatever
 * the endpoint provides so the page can render existing facilities on load.
 */
export async function listFacilities(): Promise<Facility[]> {
  const res = await apiFetch('/api/facilities');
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
