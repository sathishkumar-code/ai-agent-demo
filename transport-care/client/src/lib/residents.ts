import { ApiError, apiFetch } from './api';

/** How independently a resident moves; drives transport matching later. */
export type AmbulatoryStatus = 'ambulatory' | 'non_ambulatory' | 'limited_mobility';

/** A resident's mobility/medical needs. */
export interface MedicalNeeds {
  wheelchair: boolean;
  oxygen: boolean;
  ambulatoryStatus: AmbulatoryStatus;
}

/** Who to reach for a resident in an emergency. */
export interface EmergencyContact {
  name: string;
  phone: string;
  relationship: string;
}

/** The medical/lodging profile captured when adding a resident. */
export interface ResidentProfile {
  dob: string;
  roomNumber: string;
  admissionDate: string;
  medicalNeeds: MedicalNeeds;
  emergencyContact: EmergencyContact;
}

/** Fields the admin supplies when creating a resident. */
export interface ResidentInput {
  name: string;
  username: string;
  password: string;
  residentProfile: ResidentProfile;
}

/** A resident as returned by the API (password intentionally excluded). */
export interface Resident {
  _id: string;
  name: string;
  username: string;
  role: 'resident';
  facilityId: string;
  status: 'active' | 'inactive';
  residentProfile: ResidentProfile;
  createdAt: string;
  updatedAt: string;
}

/** Optional filters for the resident roster (mirrors the server's ?search= / ?status=). */
export interface ResidentListFilters {
  search?: string;
  status?: 'active' | 'inactive';
}

/**
 * Fields an admin can edit on an existing resident. All optional — a partial
 * patch. `residentProfile` sub-fields are themselves partial, so updating just
 * the room number is a `{ residentProfile: { roomNumber } }` payload. Setting
 * `status: 'inactive'` discharges the resident (a soft delete on the server).
 */
export interface ResidentUpdate {
  name?: string;
  status?: 'active' | 'inactive';
  residentProfile?: {
    roomNumber?: string;
    medicalNeeds?: Partial<MedicalNeeds>;
    emergencyContact?: Partial<EmergencyContact>;
  };
}

/**
 * GET /api/residents — the admin's facility-scoped resident roster (admin only).
 * Optional `search` (name, case-insensitive) and `status` filters are sent as
 * query params and applied on the server. Surfaces the server's error message
 * via ApiError.
 */
export async function listResidents(filters: ResidentListFilters = {}): Promise<Resident[]> {
  const params = new URLSearchParams();
  if (filters.search && filters.search.trim()) params.set('search', filters.search.trim());
  if (filters.status) params.set('status', filters.status);
  const query = params.toString();

  const res = await apiFetch(`/api/residents${query ? `?${query}` : ''}`);
  const data = (await res.json().catch(() => [])) as Resident[] | { error?: string };

  if (!res.ok) {
    const message = (data as { error?: string }).error ?? 'Failed to load residents.';
    throw new ApiError(res.status, message);
  }

  return Array.isArray(data) ? data : [];
}

/**
 * POST /api/residents — creates a resident (with a medical profile) scoped to the
 * admin's facility (admin only). Surfaces the server's
 * validation/authorization/conflict error message via ApiError so the form can
 * render it.
 */
export async function createResident(input: ResidentInput): Promise<Resident> {
  const res = await apiFetch('/api/residents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

  const data = (await res.json().catch(() => ({}))) as Resident & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to create resident.');
  }

  return data;
}

/**
 * PUT /api/residents/:id — edits a resident (admin only). Setting
 * `status: 'inactive'` discharges the resident; `residentProfile` fields are
 * merged onto the existing profile. Surfaces the server's error message via
 * ApiError so the caller can render it.
 */
export async function updateResident(id: string, update: ResidentUpdate): Promise<Resident> {
  const res = await apiFetch(`/api/residents/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(update),
  });

  const data = (await res.json().catch(() => ({}))) as Resident & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to update resident.');
  }

  return data;
}
