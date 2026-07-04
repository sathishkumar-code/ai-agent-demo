import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import LoginPage from './LoginPage';
import { ApiError } from '../lib/api';
import * as api from '../lib/api';
import { AuthProvider } from '../context/AuthContext';

/**
 * Covers auth-001 verification steps 5 and 6 at the component level: a
 * successful login redirects to the role-appropriate route, and a failed login
 * shows the server's 'Invalid username or password' message.
 */
describe('LoginPage', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  function renderLogin() {
    return render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/login']}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/facilities" element={<div>Facilities Page</div>} />
            <Route path="/dashboard" element={<div>Dashboard Page</div>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  function fillAndSubmit(username: string, password: string) {
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: username } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  }

  it('redirects super_admin to /facilities and stores the session on success', async () => {
    vi.spyOn(api, 'login').mockResolvedValue({
      accessToken: 'access.jwt',
      refreshToken: 'refresh.jwt',
      user: { id: 'u1', name: 'Super Admin', role: 'super_admin', facilityId: null },
    });

    renderLogin();
    fillAndSubmit('superadmin', 'Admin@123');

    expect(await screen.findByText('Facilities Page')).toBeInTheDocument();
    expect(localStorage.getItem('tc.accessToken')).toBe('access.jwt');
  });

  it('shows the error message on invalid credentials', async () => {
    vi.spyOn(api, 'login').mockRejectedValue(new ApiError(401, 'Invalid username or password'));

    renderLogin();
    fillAndSubmit('superadmin', 'wrong');

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Invalid username or password');
    });
    expect(localStorage.getItem('tc.accessToken')).toBeNull();
  });
});
