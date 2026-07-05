import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getStoredUser } from '../lib/auth';
import { listResidents, type AmbulatoryStatus, type Resident } from '../lib/residents';
import { listAvailableDrivers, type StaffMember } from '../lib/staff';
import {
  approveTransport,
  cancelTransport,
  createTransport,
  listTransports,
  listTransportTypes,
  rejectTransport,
  updateTransport,
  type Transport,
  type TransportEditInput,
  type TransportStatus,
  type TransportType,
} from '../lib/transports';
import LogoutButton from '../components/LogoutButton';

/**
 * The editable fields of a transport request (transport-008), held while the edit
 * modal is open. Medical needs are flattened for the form controls.
 */
interface EditFormState {
  transportTypeId: string;
  date: string;
  time: string;
  pickupLocation: string;
  dropoffLocation: string;
  returnNeeded: boolean;
  returnTime: string;
  outsideAgency: boolean;
  assignedDriverId: string;
  notes: string;
  wheelchair: boolean;
  oxygen: boolean;
  ambulatoryStatus: AmbulatoryStatus;
  specialInstructions: string;
}

/** The transport statuses selectable in the list filter, with display labels. */
const STATUS_FILTER_OPTIONS: { value: TransportStatus; label: string }[] = [
  { value: 'pending_approval', label: 'Pending Approval' },
  { value: 'approved', label: 'Approved' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'rejected', label: 'Rejected' },
];

/** The set of statuses accepted as a `?status=` deep-link filter (dash-001). */
const VALID_STATUS_FILTERS = new Set<TransportStatus>(
  STATUS_FILTER_OPTIONS.map((option) => option.value),
);

/** Narrows a raw `?status=` query value to a valid filter, or '' when absent/unknown. */
function statusFromParam(raw: string | null): TransportStatus | '' {
  return raw && VALID_STATUS_FILTERS.has(raw as TransportStatus) ? (raw as TransportStatus) : '';
}

/** Human-readable label for a transport status (e.g. 'scheduled' → 'Scheduled'). */
function statusLabel(status: Transport['status']): string {
  return status
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Whether the given request may be cancelled by the current user (transport-007),
 * mirroring the server's role-based rules so the Cancel action only shows when it
 * would succeed. A resident may cancel only their own pending/approved requests;
 * staff may cancel any request that is not already completed or cancelled.
 */
function canCancel(status: TransportStatus, isResident: boolean): boolean {
  if (isResident) {
    return status === 'pending_approval' || status === 'approved';
  }
  return status !== 'completed' && status !== 'cancelled';
}

/**
 * Whether the given request may be edited by the current user (transport-008),
 * mirroring the server's rules so the Edit action only shows when it would
 * succeed. Only staff (admin/case_manager) may edit, and only a request that is
 * not already completed or cancelled.
 */
function canEdit(status: TransportStatus, isResident: boolean): boolean {
  if (isResident) {
    return false;
  }
  return status !== 'completed' && status !== 'cancelled';
}

/**
 * Transports page for staff (admin, case_manager) and residents.
 *
 * Staff open a "New Request" form that selects a resident (pre-filling medical
 * needs from their profile), a transport type, an optional available driver (or an
 * outside agency), and trip details; a staff-created request is auto-approved and
 * appears as "Scheduled".
 *
 * A resident books only for themselves (transport-002): the resident field is
 * their own name, read-only, and there is no driver / outside-agency choice — the
 * server forces residentId to the logged-in user, strips those fields, and enters
 * the request as "Pending Approval" for a staff member to approve later.
 *
 * The list is role-scoped and loaded from the server (transport-003): staff see
 * every request in their facility, a resident only their own. It supports status
 * and date-range filters, and each row shows the populated resident, transport
 * type, and driver names.
 */
export default function TransportsPage() {
  const user = getStoredUser();
  const isResident = user?.role === 'resident';

  // Deep-link support (dash-001): the dashboard's Pending Approvals card navigates
  // to /transports?status=pending_approval, so the list opens pre-filtered.
  const [searchParams] = useSearchParams();

  const [transports, setTransports] = useState<Transport[]>([]);
  const [residents, setResidents] = useState<Resident[]>([]);
  const [transportTypes, setTransportTypes] = useState<TransportType[]>([]);
  const [drivers, setDrivers] = useState<StaffMember[]>([]);
  const [showForm, setShowForm] = useState(false);

  // List filters (transport-003), applied server-side. The status filter seeds
  // from the URL so a /transports?status=… deep-link opens pre-filtered (dash-001).
  const [statusFilter, setStatusFilter] = useState<TransportStatus | ''>(() =>
    statusFromParam(searchParams.get('status')),
  );
  const [fromDateFilter, setFromDateFilter] = useState('');
  const [toDateFilter, setToDateFilter] = useState('');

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

  // Ids currently being approved, so the row's Approve button disables while the
  // request is in flight (and re-enables if the server rejects it).
  const [approvingIds, setApprovingIds] = useState<Set<string>>(new Set());

  // Reject modal (transport-006): the id of the request being rejected (null when
  // the modal is closed), the mandatory reason, an in-flight flag, and any error.
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectSubmitting, setRejectSubmitting] = useState(false);
  const [rejectError, setRejectError] = useState('');

  // Ids currently being cancelled, so the row's Cancel button disables while the
  // request is in flight (and re-enables if the server rejects it). A cancel error
  // is surfaced above the list (the create-form error banner is hidden when the
  // form is closed, which is the usual state when cancelling a listed request).
  const [cancellingIds, setCancellingIds] = useState<Set<string>>(new Set());
  const [cancelError, setCancelError] = useState('');

  // Edit modal (transport-008): the id of the request being edited (null when the
  // modal is closed), the flattened editable fields, an in-flight flag, and any
  // error. Only staff may edit, and only a non-completed/non-cancelled request.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<EditFormState | null>(null);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState('');

  // Load the option lists for the form's dropdowns. A resident only needs the
  // transport types — they book for themselves and cannot pick a driver, and the
  // resident/driver rosters are staff-only endpoints (403 for a resident).
  useEffect(() => {
    let cancelled = false;
    listTransportTypes()
      .then((list) => !cancelled && setTransportTypes(list))
      .catch(() => !cancelled && setTransportTypes([]));
    if (!isResident) {
      listResidents({ status: 'active' })
        .then((list) => !cancelled && setResidents(list))
        .catch(() => !cancelled && setResidents([]));
      listAvailableDrivers()
        .then((list) => !cancelled && setDrivers(list))
        .catch(() => !cancelled && setDrivers([]));
    }
    return () => {
      cancelled = true;
    };
  }, [isResident]);

  // Load the role-scoped transport list, re-querying whenever a filter changes.
  // The server scopes the list by role (staff → whole facility, resident → own).
  useEffect(() => {
    let cancelled = false;
    listTransports({
      status: statusFilter || undefined,
      fromDate: fromDateFilter || undefined,
      toDate: toDateFilter || undefined,
    })
      .then((list) => !cancelled && setTransports(list))
      .catch(() => !cancelled && setTransports([]));
    return () => {
      cancelled = true;
    };
  }, [statusFilter, fromDateFilter, toDateFilter]);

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
      // A resident books for themselves: send their own id (the server forces it
      // regardless), omit the driver/agency choice, and let the server default the
      // medical needs from their profile. Staff supply the full request.
      const created = await createTransport({
        residentId: isResident ? user?.id ?? '' : residentId,
        transportTypeId,
        date,
        time,
        pickupLocation,
        dropoffLocation,
        returnNeeded,
        returnTime: returnNeeded && returnTime ? returnTime : undefined,
        outsideAgency: isResident ? undefined : outsideAgency,
        assignedDriverId:
          isResident || outsideAgency || !assignedDriverId ? undefined : assignedDriverId,
        medicalNeeds: isResident
          ? undefined
          : { wheelchair, oxygen, ambulatoryStatus, specialInstructions },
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

  /**
   * Staff approves a pending request (transport-005). The server flips the status
   * to 'approved' (no driver here) and stamps approvedBy; the row updates in place.
   * A rejection (e.g. it is no longer pending) surfaces the server's message.
   */
  async function handleApprove(id: string): Promise<void> {
    setError('');
    setApprovingIds((prev) => new Set(prev).add(id));
    try {
      const updated = await approveTransport(id);
      setTransports((prev) =>
        prev.map((t) => (t._id === id ? { ...t, ...updated } : t)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to approve transport request.');
    } finally {
      setApprovingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

  /** Opens the reject-reason modal for a pending request. */
  function openRejectModal(id: string): void {
    setRejectingId(id);
    setRejectReason('');
    setRejectError('');
  }

  /** Closes the reject modal without rejecting the request. */
  function closeRejectModal(): void {
    setRejectingId(null);
    setRejectReason('');
    setRejectError('');
  }

  /**
   * Staff rejects a pending request with a mandatory reason (transport-006). The
   * reason must be non-empty (mirrored on the server, which returns 400 otherwise);
   * on success the server flips the status to 'rejected' and stores the reason, and
   * the row updates in place so the reason is visible.
   */
  async function handleRejectSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!rejectingId) return;
    const reason = rejectReason.trim();
    if (!reason) {
      setRejectError('Rejection reason is required');
      return;
    }
    setRejectError('');
    setRejectSubmitting(true);
    try {
      const updated = await rejectTransport(rejectingId, reason);
      setTransports((prev) =>
        prev.map((t) => (t._id === rejectingId ? { ...t, ...updated } : t)),
      );
      closeRejectModal();
    } catch (err) {
      setRejectError(
        err instanceof Error ? err.message : 'Failed to reject transport request.',
      );
    } finally {
      setRejectSubmitting(false);
    }
  }

  /**
   * Cancels a transport request (transport-007) after a confirmation prompt. Staff
   * may cancel any non-completed, non-cancelled request; a resident may cancel only
   * their own pending/approved requests (the Cancel action is only shown when the
   * rules allow it, and the server enforces the same rules). On success the server
   * flips the status to 'cancelled' and the row updates in place; a rejection (e.g.
   * the request is no longer cancellable) surfaces the server's message.
   */
  async function handleCancel(id: string): Promise<void> {
    if (!window.confirm('Cancel this transport request? This cannot be undone.')) {
      return;
    }
    setCancelError('');
    setCancellingIds((prev) => new Set(prev).add(id));
    try {
      const updated = await cancelTransport(id);
      setTransports((prev) => prev.map((t) => (t._id === id ? { ...t, ...updated } : t)));
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : 'Failed to cancel transport request.');
    } finally {
      setCancellingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

  /** Opens the edit modal pre-filled with the request's current values. */
  function openEditModal(transport: Transport): void {
    setEditingId(transport._id);
    setEditForm({
      transportTypeId: transport.transportTypeId,
      date: transport.date,
      time: transport.time,
      pickupLocation: transport.pickupLocation,
      dropoffLocation: transport.dropoffLocation,
      returnNeeded: transport.returnNeeded,
      returnTime: transport.returnTime ?? '',
      outsideAgency: transport.outsideAgency,
      assignedDriverId: transport.assignedDriverId ?? '',
      notes: transport.notes ?? '',
      wheelchair: transport.medicalNeeds.wheelchair,
      oxygen: transport.medicalNeeds.oxygen,
      ambulatoryStatus: transport.medicalNeeds.ambulatoryStatus,
      specialInstructions: transport.medicalNeeds.specialInstructions,
    });
    setEditError('');
  }

  /** Closes the edit modal without saving. */
  function closeEditModal(): void {
    setEditingId(null);
    setEditForm(null);
    setEditError('');
  }

  /** Updates a single field of the open edit form. */
  function updateEditField<K extends keyof EditFormState>(key: K, value: EditFormState[K]): void {
    setEditForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  /**
   * Saves the edited request (transport-008; staff only). Sends the editable
   * fields as a partial update; an outside-agency or unassigned selection clears
   * the driver. On success the server returns the updated request (auto-promoting an
   * approved request to 'scheduled' when a driver is assigned), and the row updates
   * in place — the populated type/driver names are recomputed from the loaded option
   * lists so the display stays in sync. A rejection surfaces the server's message.
   */
  async function handleEditSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!editingId || !editForm) return;
    setEditError('');
    setEditSubmitting(true);
    try {
      const payload: TransportEditInput = {
        transportTypeId: editForm.transportTypeId,
        date: editForm.date,
        time: editForm.time,
        pickupLocation: editForm.pickupLocation,
        dropoffLocation: editForm.dropoffLocation,
        returnNeeded: editForm.returnNeeded,
        returnTime: editForm.returnNeeded && editForm.returnTime ? editForm.returnTime : undefined,
        outsideAgency: editForm.outsideAgency,
        assignedDriverId:
          editForm.outsideAgency || !editForm.assignedDriverId ? '' : editForm.assignedDriverId,
        medicalNeeds: {
          wheelchair: editForm.wheelchair,
          oxygen: editForm.oxygen,
          ambulatoryStatus: editForm.ambulatoryStatus,
          specialInstructions: editForm.specialInstructions,
        },
        notes: editForm.notes,
      };
      const updated = await updateTransport(editingId, payload);
      const typeRef = transportTypes.find((t) => t._id === updated.transportTypeId);
      const driverRef = drivers.find((d) => d._id === updated.assignedDriverId);
      setTransports((prev) =>
        prev.map((t) =>
          t._id === editingId
            ? {
                ...t,
                ...updated,
                transportType: typeRef
                  ? { _id: typeRef._id, name: typeRef.name }
                  : t.transportType,
                assignedDriver: driverRef ? { _id: driverRef._id, name: driverRef.name } : null,
              }
            : t,
        ),
      );
      closeEditModal();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to update transport request.');
    } finally {
      setEditSubmitting(false);
    }
  }

  const fieldClass =
    'mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none';

  // A resident's list only ever holds their own trips, and they have no resident
  // roster to map ids against — fall back to their own name.
  const residentName = (id: string): string =>
    residentsById.get(id)?.name ?? (isResident ? user?.name ?? id : id);

  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <div className="flex items-start justify-between">
        <h1 className="text-2xl font-bold text-slate-800">
          {isResident ? 'My Transports' : 'Transports'}
        </h1>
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
            {isResident ? (
              // A resident books for themselves — the field is their own name,
              // read-only (the server ignores any client-supplied residentId).
              <input
                id="residentId"
                name="residentId"
                type="text"
                aria-label="Resident"
                value={user?.name ?? ''}
                readOnly
                className={`${fieldClass} bg-slate-100`}
              />
            ) : (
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
            )}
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

          {/* A resident cannot choose an outside agency or a driver — a staff
              approver assigns transport when the request is approved. */}
          {!isResident && (
            <>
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
                  <label
                    htmlFor="assignedDriverId"
                    className="block text-sm font-medium text-slate-700"
                  >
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
            </>
          )}

          {!isResident && (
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
          )}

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

      {/* List filters (transport-003): status and an inclusive date range. */}
      <div className="mt-6 flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor="statusFilter" className="block text-sm font-medium text-slate-700">
            Filter by status
          </label>
          <select
            id="statusFilter"
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as TransportStatus | '')}
            className={fieldClass}
          >
            <option value="">All statuses</option>
            {STATUS_FILTER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="fromDateFilter" className="block text-sm font-medium text-slate-700">
            From date
          </label>
          <input
            id="fromDateFilter"
            type="date"
            aria-label="From date"
            value={fromDateFilter}
            onChange={(e) => setFromDateFilter(e.target.value)}
            className={fieldClass}
          />
        </div>
        <div>
          <label htmlFor="toDateFilter" className="block text-sm font-medium text-slate-700">
            To date
          </label>
          <input
            id="toDateFilter"
            type="date"
            aria-label="To date"
            value={toDateFilter}
            onChange={(e) => setToDateFilter(e.target.value)}
            className={fieldClass}
          />
        </div>
      </div>

      {cancelError && (
        <p role="alert" className="mt-4 text-sm text-red-600">
          {cancelError}
        </p>
      )}

      <div className="mt-4 overflow-hidden rounded-lg bg-white shadow">
        {transports.length === 0 ? (
          <p className="p-4 text-slate-500">No transport requests yet.</p>
        ) : (
          <table className="w-full text-left">
            <thead className="border-b border-slate-200 text-sm text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Resident</th>
                <th className="px-4 py-3 font-medium">Type</th>
                <th className="px-4 py-3 font-medium">Date</th>
                <th className="px-4 py-3 font-medium">Time</th>
                <th className="px-4 py-3 font-medium">Pickup</th>
                <th className="px-4 py-3 font-medium">Dropoff</th>
                <th className="px-4 py-3 font-medium">Driver</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {transports.map((transport) => (
                <tr key={transport._id} className="border-b border-slate-100 last:border-0">
                  <td className="px-4 py-3 font-medium text-slate-800">
                    {transport.resident?.name ?? residentName(transport.residentId)}
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {transport.transportType?.name ?? '—'}
                  </td>
                  <td className="px-4 py-3 text-slate-600">{transport.date}</td>
                  <td className="px-4 py-3 text-slate-600">{transport.time}</td>
                  <td className="px-4 py-3 text-slate-600">{transport.pickupLocation}</td>
                  <td className="px-4 py-3 text-slate-600">{transport.dropoffLocation}</td>
                  <td className="px-4 py-3 text-slate-600">
                    {transport.assignedDriver?.name ??
                      (transport.outsideAgency ? 'Outside agency' : '—')}
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {statusLabel(transport.status)}
                    {transport.status === 'rejected' && transport.rejectionReason && (
                      <span className="mt-1 block text-xs text-red-600">
                        Reason: {transport.rejectionReason}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    <div className="flex gap-2">
                      {!isResident && transport.status === 'pending_approval' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleApprove(transport._id)}
                            disabled={approvingIds.has(transport._id)}
                            className="rounded-md bg-emerald-600 px-3 py-1 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-60"
                          >
                            {approvingIds.has(transport._id) ? 'Approving…' : 'Approve'}
                          </button>
                          <button
                            type="button"
                            onClick={() => openRejectModal(transport._id)}
                            disabled={approvingIds.has(transport._id)}
                            className="rounded-md bg-red-600 px-3 py-1 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-60"
                          >
                            Reject
                          </button>
                        </>
                      )}
                      {canEdit(transport.status, isResident) && (
                        <button
                          type="button"
                          onClick={() => openEditModal(transport)}
                          className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100"
                        >
                          Edit
                        </button>
                      )}
                      {canCancel(transport.status, isResident) && (
                        <button
                          type="button"
                          onClick={() => handleCancel(transport._id)}
                          disabled={cancellingIds.has(transport._id)}
                          className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                        >
                          {cancellingIds.has(transport._id) ? 'Cancelling…' : 'Cancel Request'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Reject-reason modal (transport-006): a mandatory reason is entered here
          before the pending request is rejected. */}
      {rejectingId && (
        <div className="fixed inset-0 z-10 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleRejectSubmit}
            role="dialog"
            aria-modal="true"
            aria-label="Reject transport request"
            className="w-full max-w-md space-y-4 rounded-lg bg-white p-6 shadow-xl"
          >
            <h2 className="text-lg font-semibold text-slate-800">Reject Transport Request</h2>
            <p className="text-sm text-slate-500">
              Provide a reason for rejecting this request. The resident will see it.
            </p>

            <div>
              <label htmlFor="rejectionReason" className="block text-sm font-medium text-slate-700">
                Rejection Reason
              </label>
              <textarea
                id="rejectionReason"
                name="rejectionReason"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                rows={3}
                required
                className={fieldClass}
              />
            </div>

            {rejectError && (
              <p role="alert" className="text-sm text-red-600">
                {rejectError}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={closeRejectModal}
                disabled={rejectSubmitting}
                className="rounded-md border border-slate-300 px-4 py-2 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={rejectSubmitting}
                className="rounded-md bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-500 disabled:opacity-60"
              >
                {rejectSubmitting ? 'Rejecting…' : 'Reject Request'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit modal (transport-008): staff change the editable fields of a
          non-completed/non-cancelled request. */}
      {editingId && editForm && (
        <div className="fixed inset-0 z-10 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleEditSubmit}
            role="dialog"
            aria-modal="true"
            aria-label="Edit transport request"
            className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-lg bg-white p-6 shadow-xl"
          >
            <h2 className="text-lg font-semibold text-slate-800">Edit Transport Request</h2>

            <div>
              <label htmlFor="edit-transportTypeId" className="block text-sm font-medium text-slate-700">
                Transport Type
              </label>
              <select
                id="edit-transportTypeId"
                value={editForm.transportTypeId}
                onChange={(e) => updateEditField('transportTypeId', e.target.value)}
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
                <label htmlFor="edit-date" className="block text-sm font-medium text-slate-700">
                  Date
                </label>
                <input
                  id="edit-date"
                  type="date"
                  value={editForm.date}
                  onChange={(e) => updateEditField('date', e.target.value)}
                  className={fieldClass}
                  required
                />
              </div>
              <div className="flex-1">
                <label htmlFor="edit-time" className="block text-sm font-medium text-slate-700">
                  Time
                </label>
                <input
                  id="edit-time"
                  type="time"
                  value={editForm.time}
                  onChange={(e) => updateEditField('time', e.target.value)}
                  className={fieldClass}
                  required
                />
              </div>
            </div>

            <div>
              <label htmlFor="edit-pickupLocation" className="block text-sm font-medium text-slate-700">
                Pickup Location
              </label>
              <input
                id="edit-pickupLocation"
                type="text"
                value={editForm.pickupLocation}
                onChange={(e) => updateEditField('pickupLocation', e.target.value)}
                className={fieldClass}
                required
              />
            </div>

            <div>
              <label htmlFor="edit-dropoffLocation" className="block text-sm font-medium text-slate-700">
                Dropoff Location
              </label>
              <input
                id="edit-dropoffLocation"
                type="text"
                value={editForm.dropoffLocation}
                onChange={(e) => updateEditField('dropoffLocation', e.target.value)}
                className={fieldClass}
                required
              />
            </div>

            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                aria-label="Return needed"
                checked={editForm.returnNeeded}
                onChange={(e) => updateEditField('returnNeeded', e.target.checked)}
              />
              Return trip needed
            </label>

            {editForm.returnNeeded && (
              <div>
                <label htmlFor="edit-returnTime" className="block text-sm font-medium text-slate-700">
                  Return Time
                </label>
                <input
                  id="edit-returnTime"
                  type="time"
                  value={editForm.returnTime}
                  onChange={(e) => updateEditField('returnTime', e.target.value)}
                  className={fieldClass}
                />
              </div>
            )}

            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                aria-label="Outside agency"
                checked={editForm.outsideAgency}
                onChange={(e) => updateEditField('outsideAgency', e.target.checked)}
              />
              Handled by outside agency
            </label>

            {!editForm.outsideAgency && (
              <div>
                <label htmlFor="edit-assignedDriverId" className="block text-sm font-medium text-slate-700">
                  Driver
                </label>
                <select
                  id="edit-assignedDriverId"
                  value={editForm.assignedDriverId}
                  onChange={(e) => updateEditField('assignedDriverId', e.target.value)}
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
                  checked={editForm.wheelchair}
                  onChange={(e) => updateEditField('wheelchair', e.target.checked)}
                />
                Wheelchair
              </label>

              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  aria-label="Oxygen"
                  checked={editForm.oxygen}
                  onChange={(e) => updateEditField('oxygen', e.target.checked)}
                />
                Oxygen
              </label>

              <div>
                <label htmlFor="edit-ambulatoryStatus" className="block text-sm font-medium text-slate-700">
                  Ambulatory Status
                </label>
                <select
                  id="edit-ambulatoryStatus"
                  value={editForm.ambulatoryStatus}
                  onChange={(e) =>
                    updateEditField('ambulatoryStatus', e.target.value as AmbulatoryStatus)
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
                  htmlFor="edit-specialInstructions"
                  className="block text-sm font-medium text-slate-700"
                >
                  Special Instructions
                </label>
                <input
                  id="edit-specialInstructions"
                  type="text"
                  value={editForm.specialInstructions}
                  onChange={(e) => updateEditField('specialInstructions', e.target.value)}
                  className={fieldClass}
                />
              </div>
            </fieldset>

            <div>
              <label htmlFor="edit-notes" className="block text-sm font-medium text-slate-700">
                Notes
              </label>
              <input
                id="edit-notes"
                type="text"
                value={editForm.notes}
                onChange={(e) => updateEditField('notes', e.target.value)}
                className={fieldClass}
              />
            </div>

            {editError && (
              <p role="alert" className="text-sm text-red-600">
                {editError}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={closeEditModal}
                disabled={editSubmitting}
                className="rounded-md border border-slate-300 px-4 py-2 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={editSubmitting}
                className="rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700 disabled:opacity-60"
              >
                {editSubmitting ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
