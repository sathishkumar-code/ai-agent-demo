import { type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { type UserRole } from '../lib/auth';
import LogoutButton from './LogoutButton';
import NotificationBell from './NotificationBell';

/** A single navigation entry, filtered by role (layout-001 nav config). */
interface NavItem {
  label: string;
  path: string;
  roles: UserRole[];
  icon: string;
}

/**
 * The full navigation map. Each role sees only the items whose `roles` list
 * includes it, rendered in this array's order. "Transports" and "My Transports"
 * point at the same route with role-specific labels (staff vs. resident).
 *
 * Filtered per role, this yields exactly:
 *  - super_admin  → Facilities
 *  - admin        → Dashboard, Residents, Staff, Transports, Settings
 *  - case_manager → Dashboard, Transports
 *  - driver       → Dashboard
 *  - resident     → Dashboard, My Transports
 */
export const NAV_ITEMS: NavItem[] = [
  { label: 'Facilities', path: '/facilities', roles: ['super_admin'], icon: '🏢' },
  {
    label: 'Dashboard',
    path: '/dashboard',
    roles: ['admin', 'case_manager', 'driver', 'resident'],
    icon: '🏠',
  },
  { label: 'Residents', path: '/admin/residents', roles: ['admin'], icon: '🧑' },
  { label: 'Staff', path: '/admin/staff', roles: ['admin'], icon: '👥' },
  { label: 'Transports', path: '/transports', roles: ['admin', 'case_manager'], icon: '🚐' },
  { label: 'My Transports', path: '/transports', roles: ['resident'], icon: '🚐' },
  { label: 'Settings', path: '/admin/settings', roles: ['admin'], icon: '⚙️' },
];

/** Human-readable role labels for the header badge. */
export const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  admin: 'Admin',
  case_manager: 'Case Manager',
  driver: 'Driver',
  resident: 'Resident',
};

function navLinkClass({ isActive }: { isActive: boolean }): string {
  const base =
    'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors';
  return isActive
    ? `${base} bg-slate-800 text-white`
    : `${base} text-slate-600 hover:bg-slate-100`;
}

/**
 * Responsive application shell for every authenticated route (layout-001).
 *
 * - Desktop (>=768px): a fixed left sidebar holds the role-filtered nav plus a
 *   Logout control (`md:flex`, hidden on mobile).
 * - Mobile (<768px): the sidebar collapses and a bottom navigation bar shows the
 *   same items plus Logout (`md:hidden`).
 * - The header shows the user's name, a role badge, the facility name (when the
 *   user belongs to one), and the notification bell.
 *
 * This is a client-side convenience only — the server still enforces role access
 * on every API call.
 */
export default function AppShell({ children }: { children: ReactNode }) {
  const { user } = useAuth();

  // AppShell is only mounted inside ProtectedRoute, so `user` is normally set;
  // render children bare if it is ever absent so nothing depends on the chrome.
  if (!user) {
    return <>{children}</>;
  }

  const items = NAV_ITEMS.filter((item) => item.roles.includes(user.role));

  return (
    <div className="flex min-h-screen bg-slate-50">
      {/* Desktop sidebar */}
      <aside
        className="hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-white md:flex"
        aria-label="Sidebar"
      >
        <div className="border-b border-slate-200 px-6 py-4 text-lg font-bold text-slate-800">
          TransportCare
        </div>
        <nav className="flex flex-1 flex-col gap-1 p-3" aria-label="Primary">
          {items.map((item) => (
            <NavLink key={item.label} to={item.path} className={navLinkClass} end>
              <span aria-hidden="true">{item.icon}</span>
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-slate-200 p-3">
          <LogoutButton />
        </div>
      </aside>

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 py-3 md:px-8">
          <div className="flex min-w-0 flex-col">
            <span className="truncate font-semibold text-slate-800">{user.name}</span>
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                {ROLE_LABELS[user.role]}
              </span>
              {user.facilityName && <span className="truncate">{user.facilityName}</span>}
            </div>
          </div>
          <NotificationBell />
        </header>

        {/* Page content — extra bottom padding leaves room for the mobile bar. */}
        <main className="flex-1 pb-20 md:pb-0">{children}</main>
      </div>

      {/* Mobile bottom navigation */}
      <nav
        className="fixed inset-x-0 bottom-0 z-20 flex items-center justify-around border-t border-slate-200 bg-white px-2 py-1 md:hidden"
        aria-label="Bottom navigation"
      >
        {items.map((item) => (
          <NavLink
            key={item.label}
            to={item.path}
            end
            className={({ isActive }) =>
              `flex flex-col items-center gap-0.5 rounded-md px-2 py-1 text-[11px] font-medium ${
                isActive ? 'text-slate-900' : 'text-slate-500'
              }`
            }
          >
            <span aria-hidden="true" className="text-base">
              {item.icon}
            </span>
            {item.label}
          </NavLink>
        ))}
        <LogoutButton />
      </nav>
    </div>
  );
}
