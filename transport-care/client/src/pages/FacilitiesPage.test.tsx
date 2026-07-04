import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import FacilitiesPage from './FacilitiesPage';
import { AuthProvider } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import * as facilities from '../lib/facilities';

/**
 * Covers facility-001 verification step 4 at the component level: a super_admin
 * opens the Add Facility form, fills it, submits, and the new facility appears
 * in the list. Also confirms a server error (e.g. 403) is surfaced.
 */
describe('FacilitiesPage', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('tc.refreshToken', 'refresh.jwt');
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 's1', name: 'Super Admin', role: 'super_admin', facilityId: null }),
    );
    vi.restoreAllMocks();
  });

  function renderPage() {
    return render(
      <AuthProvider>
        <MemoryRouter>
          <FacilitiesPage />
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  function fillAndSubmit(name: string, address: string, phone: string) {
    fireEvent.click(screen.getByRole('button', { name: 'Add Facility' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: address } });
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: phone } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Facility' }));
  }

  it('adds the newly created facility to the list on submit', async () => {
    vi.spyOn(facilities, 'listFacilities').mockResolvedValue([]);
    vi.spyOn(facilities, 'createFacility').mockResolvedValue({
      _id: 'f1',
      name: 'Sunrise Care',
      address: '123 Main St',
      phone: '555-0100',
      status: 'active',
      createdAt: '2026-07-04T00:00:00.000Z',
      updatedAt: '2026-07-04T00:00:00.000Z',
    });

    renderPage();
    fillAndSubmit('Sunrise Care', '123 Main St', '555-0100');

    expect(await screen.findByText('Sunrise Care')).toBeInTheDocument();
    expect(screen.getByText('123 Main St')).toBeInTheDocument();
    expect(facilities.createFacility).toHaveBeenCalledWith({
      name: 'Sunrise Care',
      address: '123 Main St',
      phone: '555-0100',
    });
  });

  it('renders existing facilities loaded on mount', async () => {
    vi.spyOn(facilities, 'listFacilities').mockResolvedValue([
      {
        _id: 'f0',
        name: 'Evergreen Lodge',
        address: '9 Oak Ave',
        status: 'active',
        createdAt: '2026-07-04T00:00:00.000Z',
        updatedAt: '2026-07-04T00:00:00.000Z',
      },
    ]);

    renderPage();

    expect(await screen.findByText('Evergreen Lodge')).toBeInTheDocument();
  });

  it('re-queries the server with the search term and shows only matches', async () => {
    const listSpy = vi
      .spyOn(facilities, 'listFacilities')
      .mockImplementation(async (search?: string) => {
        const all = [
          {
            _id: 'f1',
            name: 'Sunrise Care',
            address: '123 Main St',
            status: 'active' as const,
            createdAt: '2026-07-04T00:00:00.000Z',
            updatedAt: '2026-07-04T00:00:00.000Z',
          },
          {
            _id: 'f2',
            name: 'Evergreen Lodge',
            address: '9 Oak Ave',
            status: 'active' as const,
            createdAt: '2026-07-04T00:00:00.000Z',
            updatedAt: '2026-07-04T00:00:00.000Z',
          },
        ];
        if (!search) return all;
        return all.filter((f) => f.name.toLowerCase().includes(search.toLowerCase()));
      });

    renderPage();

    // Both facilities load initially (empty search).
    expect(await screen.findByText('Sunrise Care')).toBeInTheDocument();
    expect(screen.getByText('Evergreen Lodge')).toBeInTheDocument();

    // Typing 'sun' filters to just Sunrise Care.
    fireEvent.change(screen.getByLabelText('Search facilities'), { target: { value: 'sun' } });
    await waitFor(() => {
      expect(screen.queryByText('Evergreen Lodge')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Sunrise Care')).toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledWith('sun');

    // Clearing the search brings both back.
    fireEvent.change(screen.getByLabelText('Search facilities'), { target: { value: '' } });
    expect(await screen.findByText('Evergreen Lodge')).toBeInTheDocument();
  });

  it('shows the server error message when creation is rejected', async () => {
    vi.spyOn(facilities, 'listFacilities').mockResolvedValue([]);
    vi.spyOn(facilities, 'createFacility').mockRejectedValue(
      new ApiError(403, 'Access denied'),
    );

    renderPage();
    fillAndSubmit('Test', '1 Test Rd', '');

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Access denied');
    });
    expect(screen.queryByText('Test')).not.toBeInTheDocument();
  });

  it('edits a facility name and reflects it in the list on submit', async () => {
    vi.spyOn(facilities, 'listFacilities').mockResolvedValue([
      {
        _id: 'f1',
        name: 'Sunrise Care',
        address: '123 Main St',
        phone: '555-0100',
        status: 'active',
        createdAt: '2026-07-04T00:00:00.000Z',
        updatedAt: '2026-07-04T00:00:00.000Z',
      },
    ]);
    const updateSpy = vi.spyOn(facilities, 'updateFacility').mockResolvedValue({
      _id: 'f1',
      name: 'Sunrise Care Center',
      address: '123 Main St',
      phone: '555-0100',
      status: 'active',
      createdAt: '2026-07-04T00:00:00.000Z',
      updatedAt: '2026-07-04T00:00:00.000Z',
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Sunrise Care' }));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Sunrise Care Center' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(await screen.findByText('Sunrise Care Center')).toBeInTheDocument();
    expect(updateSpy).toHaveBeenCalledWith('f1', {
      name: 'Sunrise Care Center',
      address: '123 Main St',
      phone: '555-0100',
    });
  });

  it('deactivates a facility and shows the inactive status', async () => {
    vi.spyOn(facilities, 'listFacilities').mockResolvedValue([
      {
        _id: 'f1',
        name: 'Sunrise Care',
        address: '123 Main St',
        status: 'active',
        createdAt: '2026-07-04T00:00:00.000Z',
        updatedAt: '2026-07-04T00:00:00.000Z',
      },
    ]);
    const updateSpy = vi.spyOn(facilities, 'updateFacility').mockResolvedValue({
      _id: 'f1',
      name: 'Sunrise Care',
      address: '123 Main St',
      status: 'inactive',
      createdAt: '2026-07-04T00:00:00.000Z',
      updatedAt: '2026-07-04T00:00:00.000Z',
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Deactivate Sunrise Care' }));

    // The row's status cell updates and the button flips to Activate.
    expect(await screen.findByText('inactive')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Activate Sunrise Care' }),
    ).toBeInTheDocument();
    expect(updateSpy).toHaveBeenCalledWith('f1', { status: 'inactive' });
  });

  it('creates an admin for a facility and shows a success message', async () => {
    vi.spyOn(facilities, 'listFacilities').mockResolvedValue([
      {
        _id: 'f1',
        name: 'Sunrise Care',
        address: '123 Main St',
        status: 'active',
        createdAt: '2026-07-04T00:00:00.000Z',
        updatedAt: '2026-07-04T00:00:00.000Z',
      },
    ]);
    const adminSpy = vi.spyOn(facilities, 'createFacilityAdmin').mockResolvedValue({
      _id: 'u1',
      name: 'Jane Admin',
      username: 'jane',
      role: 'admin',
      facilityId: 'f1',
      status: 'active',
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Create Admin for Sunrise Care' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Jane Admin' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'jane' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Pass@123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Admin' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Admin Jane Admin created for Sunrise Care.',
    );
    expect(adminSpy).toHaveBeenCalledWith('f1', {
      name: 'Jane Admin',
      username: 'jane',
      password: 'Pass@123',
    });
  });

  it('shows the server error when admin creation is rejected', async () => {
    vi.spyOn(facilities, 'listFacilities').mockResolvedValue([
      {
        _id: 'f1',
        name: 'Sunrise Care',
        address: '123 Main St',
        status: 'active',
        createdAt: '2026-07-04T00:00:00.000Z',
        updatedAt: '2026-07-04T00:00:00.000Z',
      },
    ]);
    vi.spyOn(facilities, 'createFacilityAdmin').mockRejectedValue(
      new ApiError(409, 'Username is already taken'),
    );

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Create Admin for Sunrise Care' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Jane Admin' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'jane' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Pass@123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Admin' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Username is already taken');
    });
  });
});
