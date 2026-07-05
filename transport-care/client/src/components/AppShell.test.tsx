import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AppShell from './AppShell';
import { AuthProvider } from '../context/AuthContext';
import type { AuthUser, UserRole } from '../lib/auth';

/**
 * Covers layout-001 verification steps 1-5 (role-filtered sidebar shows exactly
 * the expected items plus Logout), step 6 (the mobile bottom nav mirrors the same
 * items), and step 7 (header shows name, role badge, facility name, and the
 * notification bell). The AuthProvider seeds its user from localStorage on mount,
 * so seeding before render simulates a logged-in session of the given role.
 */

// Keep NotificationBell inert: its data calls resolve to empty so the bell mounts
// (proving the header wiring) without hitting a live server.
vi.mock('../lib/notifications', () => ({
  getUnreadCount: vi.fn().mockResolvedValue(0),
  listNotifications: vi.fn().mockResolvedValue([]),
  markNotificationRead: vi.fn().mockResolvedValue(undefined),
  markAllNotificationsRead: vi.fn().mockResolvedValue(undefined),
}));

function seedUser(user: AuthUser) {
  localStorage.setItem('tc.user', JSON.stringify(user));
  localStorage.setItem('tc.accessToken', 'access.jwt');
  localStorage.setItem('tc.refreshToken', 'refresh.jwt');
}

function renderShell() {
  return render(
    <MemoryRouter>
      <AuthProvider>
        <AppShell>
          <div>page body</div>
        </AppShell>
      </AuthProvider>
    </MemoryRouter>,
  );
}

function sidebar(): HTMLElement {
  return screen.getByRole('complementary', { name: 'Sidebar' });
}

/** The visible label of a nav link, minus the leading aria-hidden emoji icon. */
function labelOf(link: HTMLElement): string {
  return (link.textContent ?? '').replace(/^[^A-Za-z]+/, '').trim();
}

function sidebarNavLabels(): string[] {
  return within(sidebar())
    .getAllByRole('link')
    .map(labelOf);
}

describe('AppShell role-based navigation', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const cases: Array<{ role: UserRole; expected: string[] }> = [
    { role: 'super_admin', expected: ['Facilities'] },
    { role: 'admin', expected: ['Dashboard', 'Residents', 'Staff', 'Transports', 'Settings'] },
    { role: 'case_manager', expected: ['Dashboard', 'Transports'] },
    { role: 'driver', expected: ['Dashboard'] },
    { role: 'resident', expected: ['Dashboard', 'My Transports'] },
  ];

  for (const { role, expected } of cases) {
    it(`shows exactly [${expected.join(', ')}] + Logout in the sidebar for ${role}`, () => {
      seedUser({ id: 'u1', name: 'Test User', role, facilityId: role === 'super_admin' ? null : 'f1' });
      renderShell();

      // Nav items are exactly the expected set, in order.
      expect(sidebarNavLabels()).toEqual(expected);
      // Plus a Logout control in the sidebar.
      expect(within(sidebar()).getByRole('button', { name: 'Log out' })).toBeInTheDocument();
    });
  }

  it('points each admin nav item at its route (step 8)', () => {
    seedUser({ id: 'a1', name: 'Ann Admin', role: 'admin', facilityId: 'f1' });
    renderShell();
    const nav = sidebar();
    expect(within(nav).getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/dashboard');
    expect(within(nav).getByRole('link', { name: 'Residents' })).toHaveAttribute('href', '/admin/residents');
    expect(within(nav).getByRole('link', { name: 'Staff' })).toHaveAttribute('href', '/admin/staff');
    expect(within(nav).getByRole('link', { name: 'Transports' })).toHaveAttribute('href', '/transports');
    expect(within(nav).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/admin/settings');
  });

  it('mirrors the sidebar items in the mobile bottom navigation (step 6)', () => {
    seedUser({ id: 'a1', name: 'Ann Admin', role: 'admin', facilityId: 'f1' });
    renderShell();
    const bottom = screen.getByRole('navigation', { name: 'Bottom navigation' });
    const labels = within(bottom).getAllByRole('link').map(labelOf);
    expect(labels).toEqual(['Dashboard', 'Residents', 'Staff', 'Transports', 'Settings']);
    expect(within(bottom).getByRole('button', { name: 'Log out' })).toBeInTheDocument();
  });

  it('renders the header with name, role badge, facility name, and the bell (step 7)', () => {
    seedUser({
      id: 'a1',
      name: 'Ann Admin',
      role: 'admin',
      facilityId: 'f1',
      facilityName: 'Sunrise Care',
    });
    renderShell();
    const header = screen.getByRole('banner');
    expect(within(header).getByText('Ann Admin')).toBeInTheDocument();
    expect(within(header).getByText('Admin')).toBeInTheDocument();
    expect(within(header).getByText('Sunrise Care')).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
  });

  it('omits the facility name for a super_admin (no facility)', () => {
    seedUser({ id: 's1', name: 'Root Super', role: 'super_admin', facilityId: null });
    renderShell();
    const header = screen.getByRole('banner');
    expect(within(header).getByText('Super Admin')).toBeInTheDocument();
    expect(within(header).getByText('Root Super')).toBeInTheDocument();
  });
});
