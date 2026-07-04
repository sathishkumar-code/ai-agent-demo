import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminResidentsPage from './AdminResidentsPage';
import { AuthProvider } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import * as residents from '../lib/residents';

/**
 * Covers resident-001 verification step 5 at the component level: an admin opens
 * the Add Resident form, fills every field (account + medical profile +
 * emergency contact), submits, and the new resident appears in the roster. Also
 * confirms a server error (e.g. 409 duplicate) is surfaced without adding a row.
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

  it('adds the newly created resident to the roster on submit', async () => {
    const createSpy = vi.spyOn(residents, 'createResident').mockResolvedValue({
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
    });

    renderPage();
    fillAndSubmit();

    expect(await screen.findByText('Alice Resident')).toBeInTheDocument();
    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(screen.getByText('101')).toBeInTheDocument();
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
    vi.spyOn(residents, 'createResident').mockRejectedValue(
      new ApiError(409, 'Username is already taken'),
    );

    renderPage();
    fillAndSubmit();

    expect(await screen.findByRole('alert')).toHaveTextContent('Username is already taken');
    expect(screen.getByText('No residents added yet.')).toBeInTheDocument();
  });
});
