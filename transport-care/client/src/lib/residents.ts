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
