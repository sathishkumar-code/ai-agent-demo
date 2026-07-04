import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import StaffPage from './StaffPage';
import { AuthProvider } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import * as staff from '../lib/staff';

/**
 * Covers staff-001 verification step 6 at the component level: an admin opens the
 * Add Staff form, fills it, submits, and the new staff member appears in the
 * list. Also confirms a server error (e.g. 409 duplicate) is surfaced.
 */
describe('StaffPage', () => {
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
          <StaffPage />
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  function fillAndSubmit(name: string, username: string) {
    fireEvent.click(screen.getByRole('button', { name: 'Add Staff' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'case_manager' } });
    fireEvent.change(screen.getByLabelText('Contact Info'), { target: { value: 'x@test.com' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: username } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Pass@123' } });
    // Two buttons read "Add Staff" (toggle + submit); the submit is the last one.
    const submitButtons = screen.getAllByRole('button', { name: 'Add Staff' });
    fireEvent.click(submitButtons[submitButtons.length - 1]);
  }

  it('adds the newly created staff member to the list on submit', async () => {
    vi.spyOn(staff, 'createStaff').mockResolvedValue({
      _id: 's1',
      name: 'Bob CM',
      username: 'bob',
      role: 'case_manager',
      contactInfo: 'x@test.com',
      facilityId: 'f1',
      status: 'active',
      createdAt: '2026-07-04T00:00:00.000Z',
      updatedAt: '2026-07-04T00:00:00.000Z',
    });

    renderPage();
    fillAndSubmit('Bob CM', 'bob');

    expect(await screen.findByText('Bob CM')).toBeInTheDocument();
    expect(screen.getByText('bob')).toBeInTheDocument();
    expect(staff.createStaff).toHaveBeenCalledWith({
      name: 'Bob CM',
      role: 'case_manager',
      contactInfo: 'x@test.com',
      username: 'bob',
      password: 'Pass@123',
    });
  });

  it('surfaces a server error (e.g. duplicate username) without adding a row', async () => {
    vi.spyOn(staff, 'createStaff').mockRejectedValue(
      new ApiError(409, 'Username is already taken'),
    );

    renderPage();
    fillAndSubmit('Bob CM', 'bob');

    expect(await screen.findByRole('alert')).toHaveTextContent('Username is already taken');
    expect(screen.getByText('No staff added yet.')).toBeInTheDocument();
  });
});
