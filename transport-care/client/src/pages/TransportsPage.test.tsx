import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TransportsPage from './TransportsPage';
import { AuthProvider } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import * as residentsApi from '../lib/residents';
import * as staffApi from '../lib/staff';
import * as transportsApi from '../lib/transports';
import type { Resident } from '../lib/residents';
import type { StaffMember } from '../lib/staff';
import type { Transport } from '../lib/transports';

/** A resident with a medical profile, used to prove medical-needs pre-fill. */
function makeResident(): Resident {
  return {
    _id: 'r1',
    name: 'Alice Resident',
    username: 'alice',
    role: 'resident',
    facilityId: 'f1',
    status: 'active',
    residentProfile: {
      dob: '1945-03-15',
      roomNumber: '101',
      admissionDate: '2026-01-10',
      medicalNeeds: { wheelchair: true, oxygen: false, ambulatoryStatus: 'limited_mobility' },
      emergencyContact: { name: 'Bob Family', phone: '555-0200', relationship: 'Son' },
    },
    createdAt: '2026-07-04T00:00:00.000Z',
    updatedAt: '2026-07-04T00:00:00.000Z',
  };
}

function makeDriver(): StaffMember {
  return {
    _id: 'd1',
    name: 'Dave Driver',
    username: 'dave',
    role: 'driver',
    facilityId: 'f1',
    status: 'active',
    driverProfile: { isAvailable: true },
    createdAt: '2026-07-04T00:00:00.000Z',
    updatedAt: '2026-07-04T00:00:00.000Z',
  };
}

function makeCreatedTransport(overrides: Partial<Transport> = {}): Transport {
  return {
    _id: 't1',
    facilityId: 'f1',
    residentId: 'r1',
    transportTypeId: 'tt1',
    date: '2026-07-10',
    time: '09:00',
    pickupLocation: 'Sunrise Care',
    dropoffLocation: 'Dr. Smith Office',
    returnNeeded: true,
    returnTime: '11:00',
    assignedDriverId: 'd1',
    outsideAgency: false,
    medicalNeeds: {
      wheelchair: true,
      oxygen: false,
      ambulatoryStatus: 'limited_mobility',
      specialInstructions: '',
    },
    notes: 'Annual checkup',
    status: 'scheduled',
    createdBy: 'a1',
    approvedBy: 'a1',
    createdAt: '2026-07-04T00:00:00.000Z',
    updatedAt: '2026-07-04T00:00:00.000Z',
    ...overrides,
  };
}

/**
 * Covers transport-001 step 5: an admin opens New Request, selects a resident
 * (medical needs pre-fill from the profile), fills the fields, submits, and the
 * new transport appears in the list as "Scheduled". Also covers server-error
 * surfacing.
 */
describe('TransportsPage', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('tc.refreshToken', 'refresh.jwt');
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'a1', name: 'Ada Admin', role: 'admin', facilityId: 'f1' }),
    );
    vi.restoreAllMocks();

    vi.spyOn(residentsApi, 'listResidents').mockResolvedValue([makeResident()]);
    vi.spyOn(staffApi, 'listAvailableDrivers').mockResolvedValue([makeDriver()]);
    vi.spyOn(transportsApi, 'listTransportTypes').mockResolvedValue([
      { _id: 'tt1', name: 'Physician Visit', facilityId: 'f1', status: 'active' },
    ]);
  });

  function renderPage() {
    return render(
      <AuthProvider>
        <MemoryRouter>
          <TransportsPage />
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  it('pre-fills medical needs from the selected resident and creates a scheduled transport', async () => {
    const createSpy = vi
      .spyOn(transportsApi, 'createTransport')
      .mockResolvedValue(makeCreatedTransport());

    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));

    // The resident option is loaded from the API.
    await screen.findByRole('option', { name: 'Alice Resident' });

    // Selecting the resident pre-fills the medical-needs checkboxes from the profile
    // (wheelchair true, oxygen false, limited_mobility).
    fireEvent.change(screen.getByLabelText('Resident'), { target: { value: 'r1' } });
    await waitFor(() => {
      expect(screen.getByLabelText('Wheelchair')).toBeChecked();
    });
    expect(screen.getByLabelText('Oxygen')).not.toBeChecked();
    expect(screen.getByLabelText('Ambulatory Status')).toHaveValue('limited_mobility');

    fireEvent.change(screen.getByLabelText('Transport Type'), { target: { value: 'tt1' } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-07-10' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '09:00' } });
    fireEvent.change(screen.getByLabelText('Pickup Location'), {
      target: { value: 'Sunrise Care' },
    });
    fireEvent.change(screen.getByLabelText('Dropoff Location'), {
      target: { value: 'Dr. Smith Office' },
    });
    fireEvent.click(screen.getByLabelText('Return needed'));
    fireEvent.change(screen.getByLabelText('Return Time'), { target: { value: '11:00' } });
    fireEvent.change(screen.getByLabelText('Driver'), { target: { value: 'd1' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Annual checkup' } });

    fireEvent.click(screen.getByRole('button', { name: 'Submit Request' }));

    // The created transport appears in the list as "Scheduled".
    expect(await screen.findByText('Scheduled')).toBeInTheDocument();
    expect(screen.getByText('Alice Resident')).toBeInTheDocument();
    expect(screen.getByText('Dr. Smith Office')).toBeInTheDocument();

    expect(createSpy).toHaveBeenCalledWith({
      residentId: 'r1',
      transportTypeId: 'tt1',
      date: '2026-07-10',
      time: '09:00',
      pickupLocation: 'Sunrise Care',
      dropoffLocation: 'Dr. Smith Office',
      returnNeeded: true,
      returnTime: '11:00',
      outsideAgency: false,
      assignedDriverId: 'd1',
      medicalNeeds: {
        wheelchair: true,
        oxygen: false,
        ambulatoryStatus: 'limited_mobility',
        specialInstructions: '',
      },
      notes: 'Annual checkup',
    });
  });

  it('submits an outside-agency request with no driver', async () => {
    const createSpy = vi
      .spyOn(transportsApi, 'createTransport')
      .mockResolvedValue(
        makeCreatedTransport({ outsideAgency: true, assignedDriverId: undefined }),
      );

    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    await screen.findByRole('option', { name: 'Alice Resident' });

    fireEvent.change(screen.getByLabelText('Resident'), { target: { value: 'r1' } });
    fireEvent.change(screen.getByLabelText('Transport Type'), { target: { value: 'tt1' } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-07-10' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '09:00' } });
    fireEvent.change(screen.getByLabelText('Pickup Location'), {
      target: { value: 'Sunrise Care' },
    });
    fireEvent.change(screen.getByLabelText('Dropoff Location'), {
      target: { value: 'Dr. Smith Office' },
    });

    // Toggling outside agency hides the driver dropdown.
    fireEvent.click(screen.getByLabelText('Outside agency'));
    expect(screen.queryByLabelText('Driver')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Submit Request' }));

    expect(await screen.findByText('Scheduled')).toBeInTheDocument();
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ outsideAgency: true, assignedDriverId: undefined }),
    );
  });

  it('surfaces a server error without adding a row', async () => {
    vi.spyOn(transportsApi, 'createTransport').mockRejectedValue(
      new ApiError(400, 'Transport date must be in the future'),
    );

    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));
    await screen.findByRole('option', { name: 'Alice Resident' });

    fireEvent.change(screen.getByLabelText('Resident'), { target: { value: 'r1' } });
    fireEvent.change(screen.getByLabelText('Transport Type'), { target: { value: 'tt1' } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2020-01-01' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '09:00' } });
    fireEvent.change(screen.getByLabelText('Pickup Location'), {
      target: { value: 'Sunrise Care' },
    });
    fireEvent.change(screen.getByLabelText('Dropoff Location'), {
      target: { value: 'Dr. Smith Office' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Submit Request' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Transport date must be in the future',
    );
    expect(screen.getByText('No transport requests yet.')).toBeInTheDocument();
  });
});

/**
 * Covers transport-002 step 4: a resident opens New Request and sees their own
 * name pre-filled and read-only, with no driver / outside-agency choice. On
 * submit the request appears as "Pending Approval". The client never sends a
 * driver and does not call the staff-only resident/driver roster endpoints.
 */
describe('TransportsPage (resident)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('tc.refreshToken', 'refresh.jwt');
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'res1', name: 'Alice Resident', role: 'resident', facilityId: 'f1' }),
    );
    vi.restoreAllMocks();

    vi.spyOn(residentsApi, 'listResidents').mockResolvedValue([makeResident()]);
    vi.spyOn(staffApi, 'listAvailableDrivers').mockResolvedValue([makeDriver()]);
    vi.spyOn(transportsApi, 'listTransportTypes').mockResolvedValue([
      { _id: 'tt1', name: 'Bank Visit', facilityId: 'f1', status: 'active' },
    ]);
  });

  function renderPage() {
    return render(
      <AuthProvider>
        <MemoryRouter>
          <TransportsPage />
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  it('shows the resident name read-only with no driver field and creates a pending request', async () => {
    const listResidentsSpy = vi.spyOn(residentsApi, 'listResidents');
    const listDriversSpy = vi.spyOn(staffApi, 'listAvailableDrivers');
    const createSpy = vi.spyOn(transportsApi, 'createTransport').mockResolvedValue(
      makeCreatedTransport({
        _id: 't2',
        residentId: 'res1',
        status: 'pending_approval',
        assignedDriverId: undefined,
        approvedBy: undefined,
        dropoffLocation: 'First National Bank',
      }),
    );

    renderPage();

    // The page is titled "My Transports" for a resident.
    expect(screen.getByRole('heading', { name: 'My Transports' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'New Request' }));

    // The resident field is their own name, read-only — not a dropdown to select
    // another resident.
    const residentField = screen.getByLabelText('Resident');
    expect(residentField).toHaveValue('Alice Resident');
    expect(residentField).toHaveProperty('readOnly', true);

    // No driver or outside-agency choice, and no medical-needs fieldset.
    expect(screen.queryByLabelText('Driver')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Outside agency')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Wheelchair')).not.toBeInTheDocument();

    // The transport type is still available.
    await screen.findByRole('option', { name: 'Bank Visit' });
    fireEvent.change(screen.getByLabelText('Transport Type'), { target: { value: 'tt1' } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-07-12' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '14:00' } });
    fireEvent.change(screen.getByLabelText('Pickup Location'), {
      target: { value: 'Sunrise Care' },
    });
    fireEvent.change(screen.getByLabelText('Dropoff Location'), {
      target: { value: 'First National Bank' },
    });
    fireEvent.click(screen.getByLabelText('Return needed'));
    fireEvent.change(screen.getByLabelText('Return Time'), { target: { value: '15:30' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Monthly banking' } });

    fireEvent.click(screen.getByRole('button', { name: 'Submit Request' }));

    // The new request appears in the list as "Pending Approval".
    expect(await screen.findByText('Pending Approval')).toBeInTheDocument();
    expect(screen.getByText('Alice Resident')).toBeInTheDocument();

    // The client sends the resident's own id, no driver, no outside agency, and no
    // medical needs (the server defaults them from the resident's profile).
    expect(createSpy).toHaveBeenCalledWith({
      residentId: 'res1',
      transportTypeId: 'tt1',
      date: '2026-07-12',
      time: '14:00',
      pickupLocation: 'Sunrise Care',
      dropoffLocation: 'First National Bank',
      returnNeeded: true,
      returnTime: '15:30',
      outsideAgency: undefined,
      assignedDriverId: undefined,
      medicalNeeds: undefined,
      notes: 'Monthly banking',
    });

    // The staff-only roster endpoints are never called for a resident.
    expect(listResidentsSpy).not.toHaveBeenCalled();
    expect(listDriversSpy).not.toHaveBeenCalled();
  });
});

/**
 * Covers transport-003: the transport list is loaded from the server (role-scoped)
 * and rendered with populated resident/type/driver columns, and the status and
 * date-range filters re-query the server.
 */
function makeListItem(overrides: Partial<Transport> = {}): Transport {
  return {
    _id: 'lt1',
    facilityId: 'f1',
    residentId: 'r1',
    resident: { _id: 'r1', name: 'Alice Resident' },
    transportTypeId: 'tt1',
    transportType: { _id: 'tt1', name: 'Physician Visit' },
    assignedDriverId: 'd1',
    assignedDriver: { _id: 'd1', name: 'Dave Driver' },
    date: '2026-07-10',
    time: '09:00',
    pickupLocation: 'Sunrise Care',
    dropoffLocation: 'Dr. Smith Office',
    returnNeeded: true,
    returnTime: '11:00',
    outsideAgency: false,
    medicalNeeds: {
      wheelchair: true,
      oxygen: false,
      ambulatoryStatus: 'limited_mobility',
      specialInstructions: '',
    },
    notes: 'Annual checkup',
    status: 'scheduled',
    createdBy: 'a1',
    approvedBy: 'a1',
    createdAt: '2026-07-04T00:00:00.000Z',
    updatedAt: '2026-07-04T00:00:00.000Z',
    ...overrides,
  };
}

describe('TransportsPage list (transport-003)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('tc.refreshToken', 'refresh.jwt');
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'a1', name: 'Ada Admin', role: 'admin', facilityId: 'f1' }),
    );
    vi.restoreAllMocks();

    vi.spyOn(residentsApi, 'listResidents').mockResolvedValue([makeResident()]);
    vi.spyOn(staffApi, 'listAvailableDrivers').mockResolvedValue([makeDriver()]);
    vi.spyOn(transportsApi, 'listTransportTypes').mockResolvedValue([
      { _id: 'tt1', name: 'Physician Visit', facilityId: 'f1', status: 'active' },
    ]);
  });

  function renderPage() {
    return render(
      <AuthProvider>
        <MemoryRouter>
          <TransportsPage />
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  it('loads the role-scoped list on mount and shows populated columns', async () => {
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem(),
      makeListItem({
        _id: 'lt2',
        resident: { _id: 'r2', name: 'Mabel Resident' },
        residentId: 'r2',
        transportType: { _id: 'tt2', name: 'Bank Visit' },
        assignedDriver: null,
        assignedDriverId: undefined,
        dropoffLocation: 'First National Bank',
        status: 'pending_approval',
      }),
    ]);

    renderPage();

    // Both rows load, with the populated resident, type and driver names.
    expect(await screen.findByText('Alice Resident')).toBeInTheDocument();
    expect(screen.getByText('Mabel Resident')).toBeInTheDocument();
    expect(screen.getByText('Physician Visit')).toBeInTheDocument();
    expect(screen.getByText('Bank Visit')).toBeInTheDocument();
    expect(screen.getByText('Dave Driver')).toBeInTheDocument();
    // Status is shown per row. Scope to the table so it does not collide with the
    // status-filter <option> labels of the same text.
    const table = within(screen.getByRole('table'));
    expect(table.getByText('Scheduled')).toBeInTheDocument();
    expect(table.getByText('Pending Approval')).toBeInTheDocument();
    // The pending row has no assigned driver → an em-dash placeholder.
    expect(table.getByText('—')).toBeInTheDocument();
  });

  it('re-queries the server when the status filter changes', async () => {
    const listSpy = vi
      .spyOn(transportsApi, 'listTransports')
      .mockResolvedValue([makeListItem({ status: 'pending_approval' })]);

    renderPage();

    // Initial unfiltered load.
    await waitFor(() => expect(listSpy).toHaveBeenCalledWith({}));

    fireEvent.change(screen.getByLabelText('Filter by status'), {
      target: { value: 'pending_approval' },
    });

    await waitFor(() =>
      expect(listSpy).toHaveBeenCalledWith({ status: 'pending_approval' }),
    );
  });

  it('seeds the status filter from the URL query param (dash-001 deep-link)', async () => {
    const listSpy = vi
      .spyOn(transportsApi, 'listTransports')
      .mockResolvedValue([makeListItem({ status: 'pending_approval' })]);

    render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/transports?status=pending_approval']}>
          <TransportsPage />
        </MemoryRouter>
      </AuthProvider>,
    );

    // The initial load is already filtered to pending_approval, and the select
    // reflects it, so the dashboard's Pending Approvals card lands on a filtered list.
    await waitFor(() =>
      expect(listSpy).toHaveBeenCalledWith({ status: 'pending_approval' }),
    );
    expect(screen.getByLabelText('Filter by status')).toHaveValue('pending_approval');
  });

  it('re-queries the server when the date range changes', async () => {
    const listSpy = vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([makeListItem()]);

    renderPage();
    await waitFor(() => expect(listSpy).toHaveBeenCalledWith({}));

    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-07-10' } });
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-07-12' } });

    await waitFor(() =>
      expect(listSpy).toHaveBeenCalledWith({ fromDate: '2026-07-10', toDate: '2026-07-12' }),
    );
  });

  it('scopes the list to the resident own requests via the server', async () => {
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'res1', name: 'Alice Resident', role: 'resident', facilityId: 'f1' }),
    );
    const listSpy = vi
      .spyOn(transportsApi, 'listTransports')
      .mockResolvedValue([makeListItem({ residentId: 'res1' })]);

    renderPage();

    expect(await screen.findByText('Physician Visit')).toBeInTheDocument();
    // A resident still loads their (server-scoped) list.
    expect(listSpy).toHaveBeenCalled();
  });
});

/**
 * Covers transport-005 step 6: a staff member sees an Approve button on a pending
 * request, clicks it, and the row's status changes to "Approved". A resident sees
 * no Approve action.
 */
describe('TransportsPage approve (transport-005)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('tc.refreshToken', 'refresh.jwt');
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'a1', name: 'Ada Admin', role: 'admin', facilityId: 'f1' }),
    );
    vi.restoreAllMocks();

    vi.spyOn(residentsApi, 'listResidents').mockResolvedValue([makeResident()]);
    vi.spyOn(staffApi, 'listAvailableDrivers').mockResolvedValue([makeDriver()]);
    vi.spyOn(transportsApi, 'listTransportTypes').mockResolvedValue([
      { _id: 'tt1', name: 'Physician Visit', facilityId: 'f1', status: 'active' },
    ]);
  });

  function renderPage() {
    return render(
      <AuthProvider>
        <MemoryRouter>
          <TransportsPage />
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  it('approves a pending request and updates the row status', async () => {
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({
        _id: 'lt-pending',
        status: 'pending_approval',
        assignedDriver: null,
        assignedDriverId: undefined,
        approvedBy: undefined,
      }),
    ]);
    const approveSpy = vi.spyOn(transportsApi, 'approveTransport').mockResolvedValue(
      makeListItem({
        _id: 'lt-pending',
        status: 'approved',
        assignedDriver: null,
        assignedDriverId: undefined,
        approvedBy: 'a1',
      }),
    );

    renderPage();

    const table = within(await screen.findByRole('table'));
    expect(table.getByText('Pending Approval')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    // The row flips to "Approved" and the Approve button is gone.
    await waitFor(() => expect(table.getByText('Approved')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(approveSpy).toHaveBeenCalledWith('lt-pending');
  });

  it('does not show an Approve action to a resident', async () => {
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'res1', name: 'Alice Resident', role: 'resident', facilityId: 'f1' }),
    );
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({
        _id: 'lt-pending',
        residentId: 'res1',
        status: 'pending_approval',
        assignedDriver: null,
        assignedDriverId: undefined,
        approvedBy: undefined,
      }),
    ]);

    renderPage();

    await screen.findByText('Physician Visit');
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });
});

/**
 * Covers transport-006 step 6: a staff member sees a Reject button on a pending
 * request, clicks it to open a reason modal, submits a reason, and the row's
 * status changes to "Rejected" with the reason visible. Also covers the mandatory
 * reason (empty submit is blocked) and that a resident sees no Reject action but
 * does see the reason on a rejected request.
 */
describe('TransportsPage reject (transport-006)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('tc.refreshToken', 'refresh.jwt');
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'a1', name: 'Ada Admin', role: 'admin', facilityId: 'f1' }),
    );
    vi.restoreAllMocks();

    vi.spyOn(residentsApi, 'listResidents').mockResolvedValue([makeResident()]);
    vi.spyOn(staffApi, 'listAvailableDrivers').mockResolvedValue([makeDriver()]);
    vi.spyOn(transportsApi, 'listTransportTypes').mockResolvedValue([
      { _id: 'tt1', name: 'Physician Visit', facilityId: 'f1', status: 'active' },
    ]);
  });

  function renderPage() {
    return render(
      <AuthProvider>
        <MemoryRouter>
          <TransportsPage />
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  it('rejects a pending request via the reason modal and shows the reason', async () => {
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({
        _id: 'lt-pending',
        status: 'pending_approval',
        assignedDriver: null,
        assignedDriverId: undefined,
        approvedBy: undefined,
      }),
    ]);
    const rejectSpy = vi.spyOn(transportsApi, 'rejectTransport').mockResolvedValue(
      makeListItem({
        _id: 'lt-pending',
        status: 'rejected',
        assignedDriver: null,
        assignedDriverId: undefined,
        approvedBy: undefined,
        rejectionReason: 'No drivers available on that date',
      }),
    );

    renderPage();

    const table = within(await screen.findByRole('table'));
    expect(table.getByText('Pending Approval')).toBeInTheDocument();

    // Clicking Reject opens the reason modal.
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Rejection Reason'), {
      target: { value: 'No drivers available on that date' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Reject Request' }));

    // The row flips to "Rejected", the reason is visible, and the modal closes.
    await waitFor(() => expect(table.getByText('Rejected')).toBeInTheDocument());
    expect(table.getByText(/No drivers available on that date/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
    expect(rejectSpy).toHaveBeenCalledWith('lt-pending', 'No drivers available on that date');
  });

  it('blocks submitting the modal with an empty reason', async () => {
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({
        _id: 'lt-pending',
        status: 'pending_approval',
        assignedDriver: null,
        assignedDriverId: undefined,
        approvedBy: undefined,
      }),
    ]);
    const rejectSpy = vi.spyOn(transportsApi, 'rejectTransport');

    renderPage();

    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    const dialogEl = screen.getByRole('dialog');
    const dialog = within(dialogEl);
    // Submit with a whitespace-only reason — the client blocks it and never calls
    // the API. (fireEvent.submit bypasses the native required-field guard so the
    // component's own validation is exercised.)
    fireEvent.change(dialog.getByLabelText('Rejection Reason'), { target: { value: '   ' } });
    fireEvent.submit(dialogEl);

    expect(await dialog.findByRole('alert')).toHaveTextContent('Rejection reason is required');
    expect(rejectSpy).not.toHaveBeenCalled();
  });

  it('surfaces a server error in the modal without changing the row', async () => {
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({
        _id: 'lt-pending',
        status: 'pending_approval',
        assignedDriver: null,
        assignedDriverId: undefined,
        approvedBy: undefined,
      }),
    ]);
    vi.spyOn(transportsApi, 'rejectTransport').mockRejectedValue(
      new ApiError(400, 'Request is not pending approval'),
    );

    renderPage();

    const table = within(await screen.findByRole('table'));
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Rejection Reason'), {
      target: { value: 'Too late' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Reject Request' }));

    expect(await dialog.findByRole('alert')).toHaveTextContent('Request is not pending approval');
    // The modal stays open and the row is unchanged.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(table.getByText('Pending Approval')).toBeInTheDocument();
  });

  it('shows the rejection reason to a resident and no Reject action', async () => {
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'res1', name: 'Alice Resident', role: 'resident', facilityId: 'f1' }),
    );
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({
        _id: 'lt-rejected',
        residentId: 'res1',
        status: 'rejected',
        assignedDriver: null,
        assignedDriverId: undefined,
        approvedBy: undefined,
        rejectionReason: 'Appointment cancelled by clinic',
      }),
    ]);

    renderPage();

    const table = within(await screen.findByRole('table'));
    expect(table.getByText('Rejected')).toBeInTheDocument();
    expect(table.getByText(/Appointment cancelled by clinic/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
  });
});

/**
 * Covers transport-007 step 6: the Cancel button is shown conditionally per role
 * and status. Staff can cancel any non-completed/non-cancelled request; a resident
 * can cancel only their own pending/approved requests. Clicking Cancel prompts for
 * confirmation, then flips the row's status to "Cancelled".
 */
describe('TransportsPage cancel (transport-007)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('tc.refreshToken', 'refresh.jwt');
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'a1', name: 'Ada Admin', role: 'admin', facilityId: 'f1' }),
    );
    vi.restoreAllMocks();

    vi.spyOn(residentsApi, 'listResidents').mockResolvedValue([makeResident()]);
    vi.spyOn(staffApi, 'listAvailableDrivers').mockResolvedValue([makeDriver()]);
    vi.spyOn(transportsApi, 'listTransportTypes').mockResolvedValue([
      { _id: 'tt1', name: 'Physician Visit', facilityId: 'f1', status: 'active' },
    ]);
  });

  function renderPage() {
    return render(
      <AuthProvider>
        <MemoryRouter>
          <TransportsPage />
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  it('lets a staff member cancel a scheduled request after confirming', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({ _id: 'lt-scheduled', status: 'scheduled' }),
    ]);
    const cancelSpy = vi.spyOn(transportsApi, 'cancelTransport').mockResolvedValue(
      makeListItem({ _id: 'lt-scheduled', status: 'cancelled' }),
    );

    renderPage();

    const table = within(await screen.findByRole('table'));
    expect(table.getByText('Scheduled')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Request' }));

    // The row flips to "Cancelled" and the Cancel action is gone.
    await waitFor(() => expect(table.getByText('Cancelled')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Cancel Request' })).not.toBeInTheDocument();
    expect(cancelSpy).toHaveBeenCalledWith('lt-scheduled');
  });

  it('does not cancel when the confirmation is dismissed', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({ _id: 'lt-scheduled', status: 'scheduled' }),
    ]);
    const cancelSpy = vi.spyOn(transportsApi, 'cancelTransport');

    renderPage();

    const table = within(await screen.findByRole('table'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Request' }));

    // The API is never called and the row stays "Scheduled".
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(table.getByText('Scheduled')).toBeInTheDocument();
  });

  it('lets a resident cancel their own pending request but not a scheduled one', async () => {
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'res1', name: 'Alice Resident', role: 'resident', facilityId: 'f1' }),
    );
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({
        _id: 'lt-pending',
        residentId: 'res1',
        status: 'pending_approval',
        assignedDriver: null,
        assignedDriverId: undefined,
        approvedBy: undefined,
      }),
      makeListItem({
        _id: 'lt-scheduled',
        residentId: 'res1',
        status: 'scheduled',
      }),
    ]);
    const cancelSpy = vi.spyOn(transportsApi, 'cancelTransport').mockResolvedValue(
      makeListItem({
        _id: 'lt-pending',
        residentId: 'res1',
        status: 'cancelled',
        assignedDriver: null,
        assignedDriverId: undefined,
        approvedBy: undefined,
      }),
    );

    renderPage();

    const table = within(await screen.findByRole('table'));
    // Only the pending row exposes a Cancel action to the resident (the scheduled
    // one does not) — so exactly one Cancel button is present.
    const cancelButtons = screen.getAllByRole('button', { name: 'Cancel Request' });
    expect(cancelButtons).toHaveLength(1);

    fireEvent.click(cancelButtons[0]);

    await waitFor(() => expect(table.getByText('Cancelled')).toBeInTheDocument());
    expect(cancelSpy).toHaveBeenCalledWith('lt-pending');
    // The scheduled row is untouched.
    expect(table.getByText('Scheduled')).toBeInTheDocument();
  });

  it('surfaces a server error when the cancel is rejected', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({ _id: 'lt-scheduled', status: 'scheduled' }),
    ]);
    vi.spyOn(transportsApi, 'cancelTransport').mockRejectedValue(
      new ApiError(400, 'Cannot cancel a completed request'),
    );

    renderPage();

    const table = within(await screen.findByRole('table'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Request' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cannot cancel a completed request',
    );
    // The row is unchanged.
    expect(table.getByText('Scheduled')).toBeInTheDocument();
  });
});

/**
 * Covers transport-008 step 6: a staff member sees an Edit button on an editable
 * (non-completed/non-cancelled) request, opens the edit modal pre-filled with the
 * current values, changes fields, submits, and the row reflects the changes. Also
 * covers that a resident sees no Edit action and that a server error surfaces in
 * the modal without changing the row.
 */
describe('TransportsPage edit (transport-008)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('tc.refreshToken', 'refresh.jwt');
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'a1', name: 'Ada Admin', role: 'admin', facilityId: 'f1' }),
    );
    vi.restoreAllMocks();

    vi.spyOn(residentsApi, 'listResidents').mockResolvedValue([makeResident()]);
    vi.spyOn(staffApi, 'listAvailableDrivers').mockResolvedValue([makeDriver()]);
    vi.spyOn(transportsApi, 'listTransportTypes').mockResolvedValue([
      { _id: 'tt1', name: 'Physician Visit', facilityId: 'f1', status: 'active' },
    ]);
  });

  function renderPage() {
    return render(
      <AuthProvider>
        <MemoryRouter>
          <TransportsPage />
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  it('edits a request via the modal and reflects the changes in the row', async () => {
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({ _id: 'lt-sched', status: 'scheduled' }),
    ]);
    const updateSpy = vi.spyOn(transportsApi, 'updateTransport').mockResolvedValue(
      makeCreatedTransport({
        _id: 'lt-sched',
        status: 'scheduled',
        dropoffLocation: 'New Clinic',
        date: '2026-07-15',
      }),
    );

    renderPage();

    const table = within(await screen.findByRole('table'));
    expect(table.getByText('Dr. Smith Office')).toBeInTheDocument();

    // Open the edit modal — it is pre-filled with the current values.
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialogEl = screen.getByRole('dialog');
    const dialog = within(dialogEl);
    expect(dialog.getByLabelText('Dropoff Location')).toHaveValue('Dr. Smith Office');

    // Change the dropoff and date, then save.
    fireEvent.change(dialog.getByLabelText('Dropoff Location'), {
      target: { value: 'New Clinic' },
    });
    fireEvent.change(dialog.getByLabelText('Date'), { target: { value: '2026-07-15' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));

    // The row reflects the new dropoff and the modal closes.
    await waitFor(() => expect(table.getByText('New Clinic')).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    expect(updateSpy).toHaveBeenCalledWith(
      'lt-sched',
      expect.objectContaining({ dropoffLocation: 'New Clinic', date: '2026-07-15' }),
    );
  });

  it('assigns a driver via the dropdown and the row becomes Scheduled (transport-009)', async () => {
    // An approved request with no driver — the transport-009 assignment flow.
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({
        _id: 'lt-appr',
        status: 'approved',
        assignedDriverId: undefined,
        assignedDriver: null,
      }),
    ]);
    const updateSpy = vi.spyOn(transportsApi, 'updateTransport').mockResolvedValue(
      makeCreatedTransport({ _id: 'lt-appr', status: 'scheduled', assignedDriverId: 'd1' }),
    );

    renderPage();

    const table = within(await screen.findByRole('table'));

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = within(screen.getByRole('dialog'));

    // The driver dropdown offers only available drivers (from listAvailableDrivers).
    // Wait for the async driver list to load so the option is present.
    await dialog.findByRole('option', { name: 'Dave Driver' });
    const driverSelect = dialog.getByLabelText('Driver');

    fireEvent.change(driverSelect, { target: { value: 'd1' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));

    // The server auto-transitions approved + driver → scheduled; the row reflects it.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(table.getByText('Scheduled')).toBeInTheDocument();
    expect(updateSpy).toHaveBeenCalledWith(
      'lt-appr',
      expect.objectContaining({ assignedDriverId: 'd1', outsideAgency: false }),
    );
  });

  it('switching to outside agency hides the driver dropdown and clears the driver (transport-009)', async () => {
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({ _id: 'lt-sched', status: 'scheduled' }),
    ]);
    const updateSpy = vi.spyOn(transportsApi, 'updateTransport').mockResolvedValue(
      makeCreatedTransport({
        _id: 'lt-sched',
        status: 'scheduled',
        outsideAgency: true,
        assignedDriverId: undefined,
      }),
    );

    renderPage();

    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = within(screen.getByRole('dialog'));

    // The driver dropdown is present until outside agency is chosen.
    expect(dialog.getByLabelText('Driver')).toBeInTheDocument();
    fireEvent.click(dialog.getByLabelText('Outside agency'));
    expect(dialog.queryByLabelText('Driver')).not.toBeInTheDocument();

    fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // The driver is cleared client-side (empty assignedDriverId) when outside agency is on.
    expect(updateSpy).toHaveBeenCalledWith(
      'lt-sched',
      expect.objectContaining({ outsideAgency: true, assignedDriverId: '' }),
    );
  });

  it('does not show an Edit action to a resident', async () => {
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'res1', name: 'Alice Resident', role: 'resident', facilityId: 'f1' }),
    );
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({ _id: 'lt-sched', residentId: 'res1', status: 'scheduled' }),
    ]);

    renderPage();

    await screen.findByText('Physician Visit');
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('does not show an Edit action on a completed request', async () => {
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({ _id: 'lt-done', status: 'completed' }),
    ]);

    renderPage();

    await screen.findByText('Physician Visit');
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('surfaces a server error in the modal without changing the row', async () => {
    vi.spyOn(transportsApi, 'listTransports').mockResolvedValue([
      makeListItem({ _id: 'lt-sched', status: 'scheduled' }),
    ]);
    vi.spyOn(transportsApi, 'updateTransport').mockRejectedValue(
      new ApiError(400, 'Transport date must be in the future'),
    );

    renderPage();

    const table = within(await screen.findByRole('table'));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Date'), { target: { value: '2020-01-01' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));

    expect(await dialog.findByRole('alert')).toHaveTextContent(
      'Transport date must be in the future',
    );
    // The modal stays open and the row is unchanged.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(table.getByText('Dr. Smith Office')).toBeInTheDocument();
  });
});
