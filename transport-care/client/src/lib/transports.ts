import { ApiError, apiFetch } from './api';
import type { AmbulatoryStatus } from './residents';

/**
 * A transport's medical needs. Mirrors the resident's medical profile but adds a
 * per-trip `specialInstructions` note. When a request omits medicalNeeds the
 * server defaults them from the resident's profile.
 */
export interface TransportMedicalNeeds {
  wheelchair: boolean;
  oxygen: boolean;
  ambulatoryStatus: AmbulatoryStatus;
  specialInstructions: string;
}

/** Transport lifecycle status as returned by the API. */
export type TransportStatus =
  | 'pending_approval'
  | 'approved'
  | 'scheduled'
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'rejected';

/**
 * A transport type category as returned by the API. The full CRUD lives in
 * ttype-001; the transport-request form only needs to read the active types to
 * populate its dropdown, so it consumes GET /api/transport-types read-only.
 */
export interface TransportType {
  _id: string;
  name: string;
  facilityId: string;
  status: 'active' | 'inactive';
}

/** Fields staff supply when creating a transport request. */
export interface TransportInput {
  residentId: string;
  transportTypeId: string;
  date: string;
  time: string;
  pickupLocation: string;
  dropoffLocation: string;
  returnNeeded: boolean;
  returnTime?: string;
  assignedDriverId?: string;
  outsideAgency?: boolean;
  /** Optional — the server defaults these from the resident when omitted. */
  medicalNeeds?: TransportMedicalNeeds;
  notes?: string;
}

/** A reference populated with its name by the list endpoint (resident/type/driver). */
export interface PopulatedRef {
  _id: string;
  name: string;
}

/** A transport as returned by the API. */
export interface Transport {
  _id: string;
  facilityId: string;
  residentId: string;
  transportTypeId: string;
  date: string;
  time: string;
  pickupLocation: string;
  dropoffLocation: string;
  returnNeeded: boolean;
  returnTime?: string;
  assignedDriverId?: string;
  outsideAgency: boolean;
  medicalNeeds: TransportMedicalNeeds;
  notes?: string;
  status: TransportStatus;
  createdBy: string;
  approvedBy?: string;
  /** Why the request was rejected (transport-006); present only when rejected. */
  rejectionReason?: string;
  createdAt: string;
  updatedAt: string;
  /**
   * Populated references, present on the list endpoint (transport-003). The POST
   * response omits them, so they are optional. `assignedDriver` is null when no
   * driver is assigned.
   */
  resident?: PopulatedRef | null;
  transportType?: PopulatedRef | null;
  assignedDriver?: PopulatedRef | null;
}

/**
 * Fields an admin/case_manager may edit on a non-completed, non-cancelled request
 * (transport-008). Every field is optional — only the supplied ones are changed;
 * an empty `assignedDriverId` unassigns the driver.
 */
export interface TransportEditInput {
  date?: string;
  time?: string;
  pickupLocation?: string;
  dropoffLocation?: string;
  returnNeeded?: boolean;
  returnTime?: string;
  transportTypeId?: string;
  assignedDriverId?: string;
  outsideAgency?: boolean;
  medicalNeeds?: TransportMedicalNeeds;
  notes?: string;
}

/** Optional filters for the transport list (mirrors the server's query params). */
export interface TransportListFilters {
  status?: TransportStatus;
  fromDate?: string;
  toDate?: string;
}

/**
 * GET /api/transports — the role-scoped transport list (transport-003). Staff
 * (admin/case_manager) receive every request in their facility; a resident
 * receives only their own. Optional `status` and `fromDate`/`toDate` filters are
 * sent as query params and applied on the server. Each entry carries the
 * populated resident, transport type, and assigned driver names. Surfaces the
 * server's error message via ApiError.
 */
export async function listTransports(filters: TransportListFilters = {}): Promise<Transport[]> {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.fromDate && filters.fromDate.trim()) params.set('fromDate', filters.fromDate.trim());
  if (filters.toDate && filters.toDate.trim()) params.set('toDate', filters.toDate.trim());
  const query = params.toString();

  const res = await apiFetch(`/api/transports${query ? `?${query}` : ''}`);
  const data = (await res.json().catch(() => [])) as Transport[] | { error?: string };

  if (!res.ok) {
    const message = (data as { error?: string }).error ?? 'Failed to load transport requests.';
    throw new ApiError(res.status, message);
  }

  return Array.isArray(data) ? data : [];
}

/**
 * GET /api/transports/driver/my-schedule — the logged-in driver's assigned
 * transports for a single day (driver-001). When `date` (YYYY-MM-DD) is omitted the
 * server defaults to today. Entries are sorted by time ascending and carry the
 * populated resident and transport type names alongside the trip details. Surfaces
 * the server's error message via ApiError.
 */
export async function driverSchedule(date?: string): Promise<Transport[]> {
  const params = new URLSearchParams();
  if (date && date.trim()) params.set('date', date.trim());
  const query = params.toString();

  const res = await apiFetch(`/api/transports/driver/my-schedule${query ? `?${query}` : ''}`);
  const data = (await res.json().catch(() => [])) as Transport[] | { error?: string };

  if (!res.ok) {
    const message = (data as { error?: string }).error ?? 'Failed to load your schedule.';
    throw new ApiError(res.status, message);
  }

  return Array.isArray(data) ? data : [];
}

/**
 * POST /api/transports — creates a transport request (admin or case_manager). A
 * staff-created request is auto-approved server-side (status 'scheduled' when a
 * driver/outside agency is set). Surfaces the server's
 * validation/authorization error message via ApiError so the form can render it.
 */
export async function createTransport(input: TransportInput): Promise<Transport> {
  const res = await apiFetch('/api/transports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

  const data = (await res.json().catch(() => ({}))) as Transport & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to create transport request.');
  }

  return data;
}

/**
 * PUT /api/transports/:id/approve — approves a pending resident request
 * (transport-005; admin or case_manager only). When `assignedDriverId` is
 * supplied the request becomes 'scheduled' with that driver; otherwise it becomes
 * 'approved'. Returns the updated transport. Surfaces the server's error message
 * (e.g. the 400 for a request that is no longer pending) via ApiError.
 */
export async function approveTransport(
  id: string,
  assignedDriverId?: string,
): Promise<Transport> {
  const body = assignedDriverId ? { assignedDriverId } : {};
  const res = await apiFetch(`/api/transports/${id}/approve`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const data = (await res.json().catch(() => ({}))) as Transport & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to approve transport request.');
  }

  return data;
}

/**
 * PUT /api/transports/:id/reject — rejects a pending resident request
 * (transport-006; admin or case_manager only). A non-empty `rejectionReason` is
 * mandatory; the request becomes 'rejected' and the reason is stored so the
 * resident can see why it was declined. Returns the updated transport. Surfaces
 * the server's error message (e.g. the 400 for a missing reason or a request that
 * is no longer pending) via ApiError.
 */
export async function rejectTransport(
  id: string,
  rejectionReason: string,
): Promise<Transport> {
  const res = await apiFetch(`/api/transports/${id}/reject`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rejectionReason }),
  });

  const data = (await res.json().catch(() => ({}))) as Transport & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to reject transport request.');
  }

  return data;
}

/**
 * PUT /api/transports/:id/cancel — cancels a transport request (transport-007).
 * Admin/case_manager may cancel any non-completed, non-cancelled request; a
 * resident may cancel only their own pending/approved requests. On success the
 * request becomes 'cancelled'. Returns the updated transport. Surfaces the
 * server's error message (e.g. the 400 for a completed request or the 403 for a
 * resident cancelling a non-pending/approved request) via ApiError.
 */
export async function cancelTransport(id: string): Promise<Transport> {
  const res = await apiFetch(`/api/transports/${id}/cancel`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
  });

  const data = (await res.json().catch(() => ({}))) as Transport & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to cancel transport request.');
  }

  return data;
}

/**
 * PUT /api/transports/:id — edits a transport request (transport-008; admin or
 * case_manager only). Only the supplied fields change (a partial update); the
 * request must not be completed or cancelled. When a driver is assigned and the
 * request was 'approved' the server auto-transitions it to 'scheduled'. Returns
 * the updated transport. Surfaces the server's error message (e.g. the 400 for a
 * completed/cancelled request or an invalid field) via ApiError.
 */
export async function updateTransport(
  id: string,
  input: TransportEditInput,
): Promise<Transport> {
  const res = await apiFetch(`/api/transports/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });

  const data = (await res.json().catch(() => ({}))) as Transport & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to update transport request.');
  }

  return data;
}

/**
 * PUT /api/transports/:id/status — the assigned driver advances a trip along
 * scheduled → in_progress → completed (driver-002; driver only). Returns the
 * updated transport. Surfaces the server's error message (e.g. the 400 for an
 * invalid transition or the 403 when the caller is not the assigned driver) via
 * ApiError.
 */
export async function updateTransportStatus(
  id: string,
  status: 'in_progress' | 'completed',
): Promise<Transport> {
  const res = await apiFetch(`/api/transports/${id}/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  });

  const data = (await res.json().catch(() => ({}))) as Transport & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to update transport status.');
  }

  return data;
}

/**
 * GET /api/transport-types — the facility's active transport type categories, used
 * to populate the transport-request form's type dropdown. This endpoint is owned
 * by ttype-001; here it is consumed read-only. Surfaces the server's error message
 * via ApiError.
 */
export async function listTransportTypes(): Promise<TransportType[]> {
  const res = await apiFetch('/api/transport-types');
  const data = (await res.json().catch(() => [])) as TransportType[] | { error?: string };

  if (!res.ok) {
    const message = (data as { error?: string }).error ?? 'Failed to load transport types.';
    throw new ApiError(res.status, message);
  }

  return Array.isArray(data) ? data : [];
}
