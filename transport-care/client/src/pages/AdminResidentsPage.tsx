import { useEffect, useState, type FormEvent } from 'react';
import { getStoredUser } from '../lib/auth';
import {
  createResident,
  listResidents,
  updateResident,
  type AmbulatoryStatus,
  type Resident,
} from '../lib/residents';
import LogoutButton from '../components/LogoutButton';

/** Human-readable labels for the ambulatory-status options. */
const AMBULATORY_LABELS: Record<AmbulatoryStatus, string> = {
  ambulatory: 'Ambulatory',
  non_ambulatory: 'Non-ambulatory',
  limited_mobility: 'Limited mobility',
};

/**
 * Status label shown in the roster. A discharged resident is stored as
 * 'inactive' server-side but surfaced as 'discharged' to the admin.
 */
function statusLabel(status: Resident['status']): string {
  return status === 'inactive' ? 'discharged' : 'active';
}

/** Renders an ISO admission date as a plain YYYY-MM-DD, or a dash if unset. */
function formatAdmissionDate(value: string): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString().slice(0, 10);
}

/**
 * Admin-only Residents page. Renders an "Add Resident" form capturing the
 * resident's account (name, username, password) and medical profile (dob, room,
 * admission date, medical needs, emergency contact) that posts to
 * POST /api/residents. A newly added resident appears in the roster on submit.
 */
export default function AdminResidentsPage() {
  const user = getStoredUser();
  const [residents, setResidents] = useState<Resident[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | ''>('');
  const [showForm, setShowForm] = useState(false);

  // Account fields.
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  // Medical-profile fields.
  const [dob, setDob] = useState('');
  const [roomNumber, setRoomNumber] = useState('');
  const [admissionDate, setAdmissionDate] = useState('');
  const [wheelchair, setWheelchair] = useState(false);
  const [oxygen, setOxygen] = useState(false);
  const [ambulatoryStatus, setAmbulatoryStatus] = useState<AmbulatoryStatus>('ambulatory');

  // Emergency-contact fields.
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactRelationship, setContactRelationship] = useState('');

  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Per-row edit state: the resident whose room number is being edited, and a
  // row-level error surfaced when an edit/discharge fails.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRoom, setEditRoom] = useState('');
  const [rowError, setRowError] = useState('');

  function startEdit(resident: Resident): void {
    setEditingId(resident._id);
    setEditRoom(resident.residentProfile.roomNumber);
    setRowError('');
  }

  function cancelEdit(): void {
    setEditingId(null);
    setEditRoom('');
    setRowError('');
  }

  /** Replaces a resident in the roster with its updated server copy. */
  function applyUpdate(updated: Resident): void {
    setResidents((prev) => prev.map((r) => (r._id === updated._id ? updated : r)));
  }

  async function handleSaveRoom(resident: Resident): Promise<void> {
    setRowError('');
    try {
      const updated = await updateResident(resident._id, {
        residentProfile: { roomNumber: editRoom },
      });
      applyUpdate(updated);
      cancelEdit();
    } catch (err) {
      setRowError(err instanceof Error ? err.message : 'Failed to update resident.');
    }
  }

  async function handleStatusChange(
    resident: Resident,
    status: 'active' | 'inactive',
  ): Promise<void> {
    setRowError('');
    try {
      const updated = await updateResident(resident._id, { status });
      applyUpdate(updated);
    } catch (err) {
      setRowError(err instanceof Error ? err.message : 'Failed to update resident.');
    }
  }

  // Load (and re-query) the facility roster whenever the filters change.
  useEffect(() => {
    let cancelled = false;
    listResidents({ search, status: statusFilter || undefined })
      .then((list) => {
        if (!cancelled) setResidents(list);
      })
      .catch(() => {
        // A load failure leaves the list empty; adding still works.
        if (!cancelled) setResidents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [search, statusFilter]);

  function resetForm(): void {
    setName('');
    setUsername('');
    setPassword('');
    setDob('');
    setRoomNumber('');
    setAdmissionDate('');
    setWheelchair(false);
    setOxygen(false);
    setAmbulatoryStatus('ambulatory');
    setContactName('');
    setContactPhone('');
    setContactRelationship('');
    setError('');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const created = await createResident({
        name,
        username,
        password,
        residentProfile: {
          dob,
          roomNumber,
          admissionDate,
          medicalNeeds: { wheelchair, oxygen, ambulatoryStatus },
          emergencyContact: {
            name: contactName,
            phone: contactPhone,
            relationship: contactRelationship,
          },
        },
      });
      setResidents((prev) => [created, ...prev]);
      resetForm();
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create resident.');
    } finally {
      setSubmitting(false);
    }
  }

  const fieldClass =
    'mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none';

  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <div className="flex items-start justify-between">
        <h1 className="text-2xl font-bold text-slate-800">Residents</h1>
        <LogoutButton />
      </div>
      <p className="mt-2 text-slate-500">
        Signed in as {user?.name ?? 'unknown'} ({user?.role ?? 'unknown'}).
      </p>

      <div className="mt-6 flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={() => {
            resetForm();
            setShowForm((open) => !open);
          }}
          className="rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700"
        >
          {showForm ? 'Cancel' : 'Add Resident'}
        </button>
        <input
          type="search"
          aria-label="Search residents"
          placeholder="Search residents by name…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full max-w-xs rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
        />
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'active' | 'inactive' | '')}
          className="rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
      </div>

      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="mt-4 max-w-lg space-y-4 rounded-lg bg-white p-6 shadow"
        >
          <h2 className="text-lg font-semibold text-slate-800">Add Resident</h2>

          <div>
            <label htmlFor="name" className="block text-sm font-medium text-slate-700">
              Name
            </label>
            <input
              id="name"
              name="name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={fieldClass}
              required
            />
          </div>

          <div>
            <label htmlFor="username" className="block text-sm font-medium text-slate-700">
              Username
            </label>
            <input
              id="username"
              name="username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className={fieldClass}
              required
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium text-slate-700">
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={fieldClass}
              required
            />
          </div>

          <div>
            <label htmlFor="dob" className="block text-sm font-medium text-slate-700">
              Date of Birth
            </label>
            <input
              id="dob"
              name="dob"
              type="date"
              value={dob}
              onChange={(e) => setDob(e.target.value)}
              className={fieldClass}
              required
            />
          </div>

          <div>
            <label htmlFor="roomNumber" className="block text-sm font-medium text-slate-700">
              Room Number
            </label>
            <input
              id="roomNumber"
              name="roomNumber"
              type="text"
              value={roomNumber}
              onChange={(e) => setRoomNumber(e.target.value)}
              className={fieldClass}
              required
            />
          </div>

          <div>
            <label htmlFor="admissionDate" className="block text-sm font-medium text-slate-700">
              Admission Date
            </label>
            <input
              id="admissionDate"
              name="admissionDate"
              type="date"
              value={admissionDate}
              onChange={(e) => setAdmissionDate(e.target.value)}
              className={fieldClass}
              required
            />
          </div>

          <fieldset className="space-y-3 rounded-md border border-slate-200 p-4">
            <legend className="px-1 text-sm font-semibold text-slate-700">Medical Needs</legend>

            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                aria-label="Wheelchair"
                checked={wheelchair}
                onChange={(e) => setWheelchair(e.target.checked)}
              />
              Wheelchair
            </label>

            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                aria-label="Oxygen"
                checked={oxygen}
                onChange={(e) => setOxygen(e.target.checked)}
              />
              Oxygen
            </label>

            <div>
              <label
                htmlFor="ambulatoryStatus"
                className="block text-sm font-medium text-slate-700"
              >
                Ambulatory Status
              </label>
              <select
                id="ambulatoryStatus"
                name="ambulatoryStatus"
                value={ambulatoryStatus}
                onChange={(e) => setAmbulatoryStatus(e.target.value as AmbulatoryStatus)}
                className={fieldClass}
              >
                <option value="ambulatory">Ambulatory</option>
                <option value="non_ambulatory">Non-ambulatory</option>
                <option value="limited_mobility">Limited mobility</option>
              </select>
            </div>
          </fieldset>

          <fieldset className="space-y-3 rounded-md border border-slate-200 p-4">
            <legend className="px-1 text-sm font-semibold text-slate-700">
              Emergency Contact
            </legend>

            <div>
              <label htmlFor="contactName" className="block text-sm font-medium text-slate-700">
                Contact Name
              </label>
              <input
                id="contactName"
                name="contactName"
                type="text"
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
                className={fieldClass}
                required
              />
            </div>

            <div>
              <label htmlFor="contactPhone" className="block text-sm font-medium text-slate-700">
                Contact Phone
              </label>
              <input
                id="contactPhone"
                name="contactPhone"
                type="text"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                className={fieldClass}
                required
              />
            </div>

            <div>
              <label
                htmlFor="contactRelationship"
                className="block text-sm font-medium text-slate-700"
              >
                Relationship
              </label>
              <input
                id="contactRelationship"
                name="contactRelationship"
                type="text"
                value={contactRelationship}
                onChange={(e) => setContactRelationship(e.target.value)}
                className={fieldClass}
                required
              />
            </div>
          </fieldset>

          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700 disabled:opacity-60"
          >
            {submitting ? 'Adding…' : 'Add Resident'}
          </button>
        </form>
      )}

      <div className="mt-6 overflow-hidden rounded-lg bg-white shadow">
        {residents.length === 0 ? (
          <p className="p-4 text-slate-500">
            {search.trim() || statusFilter
              ? 'No residents match your filters.'
              : 'No residents added yet.'}
          </p>
        ) : (
          <table className="w-full text-left">
            <thead className="border-b border-slate-200 text-sm text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Room</th>
                <th className="px-4 py-3 font-medium">Admission Date</th>
                <th className="px-4 py-3 font-medium">Mobility</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {residents.map((resident) => {
                const editing = editingId === resident._id;
                return (
                  <tr key={resident._id} className="border-b border-slate-100 last:border-0">
                    <td className="px-4 py-3 font-medium text-slate-800">{resident.name}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {editing ? (
                        <input
                          type="text"
                          aria-label={`Room number for ${resident.name}`}
                          value={editRoom}
                          onChange={(e) => setEditRoom(e.target.value)}
                          className="w-24 rounded-md border border-slate-300 px-2 py-1 text-slate-900 focus:border-slate-500 focus:outline-none"
                        />
                      ) : (
                        resident.residentProfile.roomNumber
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {formatAdmissionDate(resident.residentProfile.admissionDate)}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {AMBULATORY_LABELS[resident.residentProfile.medicalNeeds.ambulatoryStatus]}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{statusLabel(resident.status)}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-2">
                        {editing ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleSaveRoom(resident)}
                              className="rounded-md bg-slate-800 px-3 py-1 text-sm font-medium text-white hover:bg-slate-700"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={cancelEdit}
                              className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => startEdit(resident)}
                              className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100"
                            >
                              Edit
                            </button>
                            {resident.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() => handleStatusChange(resident, 'inactive')}
                                className="rounded-md border border-red-300 px-3 py-1 text-sm font-medium text-red-700 hover:bg-red-50"
                              >
                                Discharge
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleStatusChange(resident, 'active')}
                                className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100"
                              >
                                Readmit
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {rowError && (
          <p role="alert" className="border-t border-slate-100 p-4 text-sm text-red-600">
            {rowError}
          </p>
        )}
      </div>
    </div>
  );
}
