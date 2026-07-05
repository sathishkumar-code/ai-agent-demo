import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from '../App';
import type { AuthUser } from '../lib/auth';

/**
 * Covers auth-004 client verification through the real route table:
 *  - Step 3: clicking Log out redirects to /login.
 *  - The refresh token is invalidated server-side via POST /api/auth/logout,
 *    carrying the access token as a Bearer header and the refresh token in body.
 *  - Local session storage is cleared.
 *  - Step 5: navigating back to a protected route after logout redirects to
 *    /login (the in-memory user is null once cleared).
 *
 * The AuthProvider seeds its state from localStorage on mount, so seeding a
 * user before render simulates a logged-in session.
 */
describe('LogoutButton', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function seedAdmin() {
    localStorage.setItem(
      'tc.user',
      JSON.stringify({ id: 'a1', name: 'Ann Admin', role: 'admin', facilityId: 'f1' } as AuthUser),
    );
    localStorage.setItem('tc.accessToken', 'access.jwt');
    localStorage.setItem('tc.refreshToken', 'refresh.jwt');
  }

  it('logs out, invalidates the refresh token server-side, and redirects to /login', async () => {
    seedAdmin();
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <App />
      </MemoryRouter>,
    );

    // Starts on the protected dashboard.
    expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();

    // The AppShell renders a Log out control in both the desktop sidebar and the
    // mobile bottom nav (both are in the DOM under jsdom); either logs out.
    fireEvent.click(screen.getAllByRole('button', { name: 'Log out' })[0]);

    // Step 3: redirected to the login page.
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();

    // Server-side invalidation: POST /api/auth/logout with Bearer + refresh token.
    const logoutCall = fetchMock.mock.calls.find(([url]) => url === '/api/auth/logout');
    expect(logoutCall).toBeDefined();
    const init = logoutCall?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer access.jwt');
    expect(JSON.parse(init.body as string)).toEqual({ refreshToken: 'refresh.jwt' });

    // Local session is cleared.
    expect(localStorage.getItem('tc.accessToken')).toBeNull();
    expect(localStorage.getItem('tc.refreshToken')).toBeNull();
    expect(localStorage.getItem('tc.user')).toBeNull();
  });

  it('keeps the user on /login when navigating to a protected route after logout', async () => {
    seedAdmin();
    const { unmount } = render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <App />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'Log out' })[0]);
    await screen.findByRole('button', { name: 'Sign in' });
    unmount();

    // Step 5: a fresh visit to a protected route with the cleared session
    // redirects straight to /login (no cached protected page).
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <App />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Dashboard' })).not.toBeInTheDocument();
  });
});
