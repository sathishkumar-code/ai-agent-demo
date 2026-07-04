import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from '../App';
import type { AuthUser } from '../lib/auth';

/**
 * Covers auth-002 client verification steps 5 and 6 through the real route
 * table: an unauthenticated visit to a protected route redirects to /login, and
 * an authenticated user visiting a route outside their role is redirected to
 * their own default route. Also confirms an in-role user reaches the page.
 *
 * The AuthProvider seeds its state from localStorage on mount, so seeding a
 * user before render simulates a logged-in session.
 */
describe('ProtectedRoute', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  function seedUser(user: AuthUser) {
    localStorage.setItem('tc.user', JSON.stringify(user));
    localStorage.setItem('tc.accessToken', 'access.jwt');
    localStorage.setItem('tc.refreshToken', 'refresh.jwt');
  }

  function renderAt(path: string) {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );
  }

  it('redirects an unauthenticated user from /dashboard to /login', () => {
    renderAt('/dashboard');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('redirects a super_admin away from an admin-only route to /facilities', () => {
    seedUser({ id: 's1', name: 'Super Admin', role: 'super_admin', facilityId: null });
    renderAt('/admin/residents');
    // super_admin's default route is /facilities.
    expect(screen.getByRole('heading', { name: 'Facilities' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Residents' })).not.toBeInTheDocument();
  });

  it('renders the protected page for a user whose role is whitelisted', () => {
    seedUser({ id: 'a1', name: 'Ann Admin', role: 'admin', facilityId: 'f1' });
    renderAt('/admin/residents');
    expect(screen.getByRole('heading', { name: 'Residents' })).toBeInTheDocument();
  });

  it('redirects an authenticated user from a role-mismatched route to their default', () => {
    seedUser({ id: 'a1', name: 'Ann Admin', role: 'admin', facilityId: 'f1' });
    // /facilities is super_admin only; an admin should land on /dashboard.
    renderAt('/facilities');
    expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
  });
});
