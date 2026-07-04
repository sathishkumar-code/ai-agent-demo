import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminResidentsPage from './AdminResidentsPage';
import { AuthProvider } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import * as residents from '../lib/residents';
import type { Resident, ResidentProfile } from '../lib/residents';

/** Builds a Resident API object for the roster mocks. */
function makeResident(
  overrides: Omit<Partial<Resident>, 'residentProfile'> & {
    name: string;
    _id: string;
    residentProfile?: Partial<ResidentProfile>;
  },
): Resident {
  return {
    _id: overrides._id,
    name: overrides.name,
    username: overrides.username ?? overrides.name.toLowerCase(),
    role: 'resident',
    facilityId: 'f1',
    status: overrides.status ?? 'active',
    residentProfile: {
      dob: '1945-03-15',
      roomNumber: overrides.residentProfile?.roomNumber ?? '101',
      admissionDate: overrides.residentProfile?.admissionDate ?? '2026-01-10',
      medicalNeeds: overrides.residentProfile?.medicalNeeds ?? {
        wheelchair: false,
        oxygen: false,
        ambulatoryStatus: 'ambulatory',
      },
      emergencyContact: overrides.residentProfile?.emergencyContact ?? {
        name: 'Kin',
        phone: '555-0000',
        relationship: 'Child',
      },
    },
    createdAt: '2026-07-04T00:00:00.000Z',
    updatedAt: '2026-07-04T00:00:00.000Z',
  };
}

/**
 * Covers resident-001 (Add Resident form → roster) and resident-002 (the roster
 * is loaded from GET /api/residents on mount and re-queried as the admin searches
 * by name and filters by status). The table shows name, room, admission date, and
 * status per the resident-002 spec.
 */
describe('AdminResidentsPage', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('tc.refreshToken', 'refresh.jwt');
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'a1', name: 'Ada Admin', role: 'admin', facilityId: 'f1' }),
    );
    vi.restoreAllMocks();
  });

  function renderPage() {
    return render(
      <AuthProvider>
        <MemoryRouter>
          <AdminResidentsPage />
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  function fillAndSubmit() {
    fireEvent.click(screen.getByRole('button', { name: 'Add Resident' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Alice Resident' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Pass@123' } });
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '1945-03-15' } });
    fireEvent.change(screen.getByLabelText('Room Number'), { target: { value: '101' } });
    fireEvent.change(screen.getByLabelText('Admission Date'), { target: { value: '2026-01-10' } });
    fireEvent.click(screen.getByLabelText('Wheelchair'));
    fireEvent.change(screen.getByLabelText('Ambulatory Status'), {
      target: { value: 'limited_mobility' },
    });
    fireEvent.change(screen.getByLabelText('Contact Name'), { target: { value: 'Bob Family' } });
    fireEvent.change(screen.getByLabelText('Contact Phone'), { target: { value: '555-0200' } });
    fireEvent.change(screen.getByLabelText('Relationship'), { target: { value: 'Son' } });

    // Two buttons read "Add Resident" (toggle + submit); the submit is the last.
    const submitButtons = screen.getAllByRole('button', { name: 'Add Resident' });
    fireEvent.click(submitButtons[submitButtons.length - 1]);
  }

  it('loads the roster on mount with name, room, admission date, and status', async () => {
    vi.spyOn(residents, 'listResidents').mockResolvedValue([
      makeResident({
        _id: 'r1',
        name: 'Alice Resident',
        residentProfile: {
          roomNumber: '101',
          admissionDate: '2026-01-10',
          dob: '1945-03-15',
          medicalNeeds: { wheelchair: false, oxygen: false, ambulatoryStatus: 'ambulatory' },
          emergencyContact: { name: 'Kin', phone: '555-0000', relationship: 'Child' },
        },
      }),
    ]);

    renderPage();

    expect(await screen.findByText('Alice Resident')).toBeInTheDocument();
    expect(screen.getByText('101')).toBeInTheDocument();
    expect(screen.getByText('2026-01-10')).toBeInTheDocument();
    expect(screen.getByText('active')).toBeInTheDocument();
  });

  it('re-queries the server with the search term and shows only matches', async () => {
    const listSpy = vi.spyOn(residents, 'listResidents').mockImplementation(async (filters) => {
      if (filters?.search === 'alice') {
        return [makeResident({ _id: 'r1', name: 'Alice Resident' })];
      }
      return [
        makeResident({ _id: 'r1', name: 'Alice Resident' }),
        makeResident({ _id: 'r2', name: 'Bob Resident', residentProfile: { roomNumber: '102' } }),
      ];
    });

    renderPage();

    expect(await screen.findByText('Alice Resident')).toBeInTheDocument();
    expect(await screen.findByText('Bob Resident')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search residents'), { target: { value: 'alice' } });

    await waitFor(() => {
      expect(screen.queryByText('Bob Resident')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Alice Resident')).toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledWith({ search: 'alice', status: undefined });
  });

  it('filters the roster by status', async () => {
    const listSpy = vi.spyOn(residents, 'listResidents').mockImplementation(async (filters) => {
      if (filters?.status === 'inactive') {
        return [makeResident({ _id: 'r3', name: 'Carol Resident', status: 'inactive' })];
      }
      return [
        makeResident({ _id: 'r1', name: 'Alice Resident', status: 'active' }),
        makeResident({ _id: 'r3', name: 'Carol Resident', status: 'inactive' }),
      ];
    });

    renderPage();

    expect(await screen.findByText('Alice Resident')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'inactive' } });

    await waitFor(() => {
      expect(screen.queryByText('Alice Resident')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Carol Resident')).toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledWith({ search: '', status: 'inactive' });
  });

  it('adds the newly created resident to the roster on submit', async () => {
    vi.spyOn(residents, 'listResidents').mockResolvedValue([]);
    const createSpy = vi.spyOn(residents, 'createResident').mockResolvedValue(
      makeResident({
        _id: 'r1',
        name: 'Alice Resident',
        username: 'alice',
        status: 'active',
        residentProfile: {
          roomNumber: '101',
          admissionDate: '2026-01-10',
          dob: '1945-03-15',
          medicalNeeds: { wheelchair: true, oxygen: false, ambulatoryStatus: 'limited_mobility' },
          emergencyContact: { name: 'Bob Family', phone: '555-0200', relationship: 'Son' },
        },
      }),
    );

    renderPage();
    fillAndSubmit();

    expect(await screen.findByText('Alice Resident')).toBeInTheDocument();
    expect(screen.getByText('101')).toBeInTheDocument();
    expect(screen.getByText('2026-01-10')).toBeInTheDocument();
    expect(screen.getByText('Limited mobility')).toBeInTheDocument();

    // The whole nested payload is forwarded to the API.
    expect(createSpy).toHaveBeenCalledWith({
      name: 'Alice Resident',
      username: 'alice',
      password: 'Pass@123',
      residentProfile: {
        dob: '1945-03-15',
        roomNumber: '101',
        admissionDate: '2026-01-10',
        medicalNeeds: { wheelchair: true, oxygen: false, ambulatoryStatus: 'limited_mobility' },
        emergencyContact: { name: 'Bob Family', phone: '555-0200', relationship: 'Son' },
      },
    });
  });

  it('surfaces a server error (e.g. duplicate username) without adding a row', async () => {
    vi.spyOn(residents, 'listResidents').mockResolvedValue([]);
    vi.spyOn(residents, 'createResident').mockRejectedValue(
      new ApiError(409, 'Username is already taken'),
    );

    renderPage();
    fillAndSubmit();

    expect(await screen.findByRole('alert')).toHaveTextContent('Username is already taken');
    expect(screen.getByText('No residents added yet.')).toBeInTheDocument();
  });

  it('edits a resident room number and reflects the update (resident-003 step 5)', async () => {
    vi.spyOn(residents, 'listResidents').mockResolvedValue([
      makeResident({ _id: 'r1', name: 'Alice Resident', residentProfile: { roomNumber: '101' } }),
    ]);
    const updateSpy = vi.spyOn(residents, 'updateResident').mockResolvedValue(
      makeResident({ _id: 'r1', name: 'Alice Resident', residentProfile: { roomNumber: '205' } }),
    );

    renderPage();

    expect(await screen.findByText('101')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Room number for Alice Resident'), {
      target: { value: '205' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('205')).toBeInTheDocument();
    expect(updateSpy).toHaveBeenCalledWith('r1', { residentProfile: { roomNumber: '205' } });
  });

  it("discharges a resident and shows status 'discharged' (resident-003 step 5)", async () => {
    vi.spyOn(residents, 'listResidents').mockResolvedValue([
      makeResident({ _id: 'r1', name: 'Alice Resident', status: 'active' }),
    ]);
    const updateSpy = vi.spyOn(residents, 'updateResident').mockResolvedValue(
      makeResident({ _id: 'r1', name: 'Alice Resident', status: 'inactive' }),
    );

    renderPage();

    expect(await screen.findByText('active')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Discharge' }));

    expect(await screen.findByText('discharged')).toBeInTheDocument();
    expect(updateSpy).toHaveBeenCalledWith('r1', { status: 'inactive' });
    // The action flips to Readmit once discharged.
    expect(screen.getByRole('button', { name: 'Readmit' })).toBeInTheDocument();
  });

  it('surfaces a row-level error when an update is rejected', async () => {
    vi.spyOn(residents, 'listResidents').mockResolvedValue([
      makeResident({ _id: 'r1', name: 'Alice Resident', status: 'active' }),
    ]);
    vi.spyOn(residents, 'updateResident').mockRejectedValue(
      new ApiError(404, 'Resident not found'),
    );

    renderPage();

    expect(await screen.findByText('Alice Resident')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discharge' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Resident not found');
  });
});
