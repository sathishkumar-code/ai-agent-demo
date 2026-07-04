import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { getStoredUser } from '../lib/auth';
import { listResidents, type Resident } from '../lib/residents';
import { listAvailableDrivers, type StaffMember } from '../lib/staff';
import {
  createTransport,
  listTransportTypes,
  type Transport,
  type TransportType,
} from '../lib/transports';
import LogoutButton from '../components/LogoutButton';

/** Human-readable label for a transport status (e.g. 'scheduled' → 'Scheduled'). */
function statusLabel(status: Transport['status']): string {
  return status
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Staff-only Transports page (admin, case_manager). Renders a "New Request" form
 * that selects a resident (pre-filling medical needs from their profile), a
 * transport type, an optional available driver (or an outside agency), and trip
 * details, then posts to POST /api/transports. A staff-created request is
 * auto-approved server-side, so the newly created transport appears in the
 * session list as "Scheduled".
 *
 * The persistent, role-scoped transport list is a later feature (transport-003);
 * here the list is seeded from the requests created in this session.
 */
export default function TransportsPage() {
  const user = getStoredUser();

  const [transports, setTransports] = useState<Transport[]>([]);
  const [residents, setResidents] = useState<Resident[]>([]);
  const [transportTypes, setTransportTypes] = useState<TransportType[]>([]);
  const [drivers, setDrivers] = useState<StaffMember[]>([]);
  const [showForm, setShowForm] = useState(false);

  // Form fields.
  const [residentId, setResidentId] = useState('');
  const [transportTypeId, setTransportTypeId] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [pickupLocation, setPickupLocation] = useState('');
  const [dropoffLocation, setDropoffLocation] = useState('');
  const [returnNeeded, setReturnNeeded] = useState(false);
  const [returnTime, setReturnTime] = useState('');
  const [outsideAgency, setOutsideAgency] = useState(false);
  const [assignedDriverId, setAssignedDriverId] = useState('');
  const [notes, setNotes] = useState('');

  // Medical needs (pre-filled from the selected resident, editable per trip).
  const [wheelchair, setWheelchair] = useState(false);
  const [oxygen, setOxygen] = useState(false);
  const [ambulatoryStatus, setAmbulatoryStatus] =
    useState<Resident['residentProfile']['medicalNeeds']['ambulatoryStatus']>('ambulatory');
  const [specialInstructions, setSpecialInstructions] = useState('');

  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Load the option lists once for the form's dropdowns.
  useEffect(() => {
    let cancelled = false;
    listResidents({ status: 'active' })
      .then((list) => !cancelled && setResidents(list))
      .catch(() => !cancelled && setResidents([]));
    listTransportTypes()
      .then((list) => !cancelled && setTransportTypes(list))
      .catch(() => !cancelled && setTransportTypes([]));
    listAvailableDrivers()
      .then((list) => !cancelled && setDrivers(list))
      .catch(() => !cancelled && setDrivers([]));
    return () => {
      cancelled = true;
    };
  }, []);

  const residentsById = useMemo(
    () => new Map(residents.map((r) => [r._id, r])),
    [residents],
  );

  /** Selecting a resident pre-fills the medical-needs fields from their profile. */
  function handleResidentChange(nextId: string): void {
    setResidentId(nextId);
    const resident = residentsById.get(nextId);
    if (resident) {
      const needs = resident.residentProfile.medicalNeeds;
      setWheelchair(needs.wheelchair);
      setOxygen(needs.oxygen);
      setAmbulatoryStatus(needs.ambulatoryStatus);
    }
  }

  function resetForm(): void {
    setResidentId('');
    setTransportTypeId('');
    setDate('');
    setTime('');
    setPickupLocation('');
    setDropoffLocation('');
    setReturnNeeded(false);
    setReturnTime('');
    setOutsideAgency(false);
    setAssignedDriverId('');
    setNotes('');
    setWheelchair(false);
    setOxygen(false);
    setAmbulatoryStatus('ambulatory');
    setSpecialInstructions('');
    setError('');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const created = await createTransport({
        residentId,
        transportTypeId,
        date,
        time,
        pickupLocation,
        dropoffLocation,
        returnNeeded,
        returnTime: returnNeeded && returnTime ? returnTime : undefined,
        outsideAgency,
        assignedDriverId: outsideAgency || !assignedDriverId ? undefined : assignedDriverId,
        medicalNeeds: { wheelchair, oxygen, ambulatoryStatus, specialInstructions },
        notes: notes || undefined,
      });
      setTransports((prev) => [created, ...prev]);
      resetForm();
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create transport request.');
    } finally {
      setSubmitting(false);
    }
  }

  const fieldClass =
    'mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none';

  const residentName = (id: string): string => residentsById.get(id)?.name ?? id;

  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <div className="flex items-start justify-between">
        <h1 className="text-2xl font-bold text-slate-800">Transports</h1>
        <LogoutButton />
      </div>
      <p className="mt-2 text-slate-500">
        Signed in as {user?.name ?? 'unknown'} ({user?.role ?? 'unknown'}).
      </p>

      <div className="mt-6">
        <button
          type="button"
          onClick={() => {
            resetForm();
            setShowForm((open) => !open);
          }}
          className="rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700"
        >
          {showForm ? 'Cancel' : 'New Request'}
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="mt-4 max-w-lg space-y-4 rounded-lg bg-white p-6 shadow"
        >
          <h2 className="text-lg font-semibold text-slate-800">New Transport Request</h2>

          <div>
            <label htmlFor="residentId" className="block text-sm font-medium text-slate-700">
              Resident
            </label>
            <select
              id="residentId"
              name="residentId"
              value={residentId}
              onChange={(e) => handleResidentChange(e.target.value)}
              className={fieldClass}
              required
            >
              <option value="">Select a resident…</option>
              {residents.map((r) => (
                <option key={r._id} value={r._id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="transportTypeId" className="block text-sm font-medium text-slate-700">
              Transport Type
            </label>
            <select
              id="transportTypeId"
              name="transportTypeId"
              value={transportTypeId}
              onChange={(e) => setTransportTypeId(e.target.value)}
              className={fieldClass}
              required
            >
              <option value="">Select a type…</option>
              {transportTypes.map((t) => (
                <option key={t._id} value={t._id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex gap-4">
            <div className="flex-1">
              <label htmlFor="date" className="block text-sm font-medium text-slate-700">
                Date
              </label>
              <input
                id="date"
                name="date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className={fieldClass}
                required
              />
            </div>
            <div className="flex-1">
              <label htmlFor="time" className="block text-sm font-medium text-slate-700">
                Time
              </label>
              <input
                id="time"
                name="time"
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className={fieldClass}
                required
              />
            </div>
          </div>

          <div>
            <label htmlFor="pickupLocation" className="block text-sm font-medium text-slate-700">
              Pickup Location
            </label>
            <input
              id="pickupLocation"
              name="pickupLocation"
              type="text"
              value={pickupLocation}
              onChange={(e) => setPickupLocation(e.target.value)}
              className={fieldClass}
              required
            />
          </div>

          <div>
            <label htmlFor="dropoffLocation" className="block text-sm font-medium text-slate-700">
              Dropoff Location
            </label>
            <input
              id="dropoffLocation"
              name="dropoffLocation"
              type="text"
              value={dropoffLocation}
              onChange={(e) => setDropoffLocation(e.target.value)}
              className={fieldClass}
              required
            />
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              aria-label="Return needed"
              checked={returnNeeded}
              onChange={(e) => setReturnNeeded(e.target.checked)}
            />
            Return trip needed
          </label>

          {returnNeeded && (
            <div>
              <label htmlFor="returnTime" className="block text-sm font-medium text-slate-700">
                Return Time
              </label>
              <input
                id="returnTime"
                name="returnTime"
                type="time"
                value={returnTime}
                onChange={(e) => setReturnTime(e.target.value)}
                className={fieldClass}
              />
            </div>
          )}

          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              aria-label="Outside agency"
              checked={outsideAgency}
              onChange={(e) => setOutsideAgency(e.target.checked)}
            />
            Handled by outside agency
          </label>

          {!outsideAgency && (
            <div>
              <label htmlFor="assignedDriverId" className="block text-sm font-medium text-slate-700">
                Driver
              </label>
              <select
                id="assignedDriverId"
                name="assignedDriverId"
                value={assignedDriverId}
                onChange={(e) => setAssignedDriverId(e.target.value)}
                className={fieldClass}
              >
                <option value="">Unassigned</option>
                {drivers.map((d) => (
                  <option key={d._id} value={d._id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          )}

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
                onChange={(e) =>
                  setAmbulatoryStatus(
                    e.target.value as Resident['residentProfile']['medicalNeeds']['ambulatoryStatus'],
                  )
                }
                className={fieldClass}
              >
                <option value="ambulatory">Ambulatory</option>
                <option value="non_ambulatory">Non-ambulatory</option>
                <option value="limited_mobility">Limited mobility</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="specialInstructions"
                className="block text-sm font-medium text-slate-700"
              >
                Special Instructions
              </label>
              <input
                id="specialInstructions"
                name="specialInstructions"
                type="text"
                value={specialInstructions}
                onChange={(e) => setSpecialInstructions(e.target.value)}
                className={fieldClass}
              />
            </div>
          </fieldset>

          <div>
            <label htmlFor="notes" className="block text-sm font-medium text-slate-700">
              Notes
            </label>
            <input
              id="notes"
              name="notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className={fieldClass}
            />
          </div>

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
            {submitting ? 'Submitting…' : 'Submit Request'}
          </button>
        </form>
      )}

      <div className="mt-6 overflow-hidden rounded-lg bg-white shadow">
        {transports.length === 0 ? (
          <p className="p-4 text-slate-500">No transport requests yet.</p>
        ) : (
          <table className="w-full text-left">
            <thead className="border-b border-slate-200 text-sm text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Resident</th>
                <th className="px-4 py-3 font-medium">Date</th>
                <th className="px-4 py-3 font-medium">Time</th>
                <th className="px-4 py-3 font-medium">Pickup</th>
                <th className="px-4 py-3 font-medium">Dropoff</th>
                <th className="px-4 py-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {transports.map((transport) => (
                <tr key={transport._id} className="border-b border-slate-100 last:border-0">
                  <td className="px-4 py-3 font-medium text-slate-800">
                    {residentName(transport.residentId)}
                  </td>
                  <td className="px-4 py-3 text-slate-600">{transport.date}</td>
                  <td className="px-4 py-3 text-slate-600">{transport.time}</td>
                  <td className="px-4 py-3 text-slate-600">{transport.pickupLocation}</td>
                  <td className="px-4 py-3 text-slate-600">{transport.dropoffLocation}</td>
                  <td className="px-4 py-3 text-slate-600">{statusLabel(transport.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
