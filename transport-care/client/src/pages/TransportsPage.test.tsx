import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
