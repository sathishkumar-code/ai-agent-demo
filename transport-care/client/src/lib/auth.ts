/**
 * Shared auth types and helpers for the client. Token persistence uses
 * localStorage for now; later features (auth-003 refresh, auth-004 logout)
 * build on these helpers.
 */

export type UserRole = 'super_admin' | 'admin' | 'case_manager' | 'driver' | 'resident';

export interface AuthUser {
  id: string;
  name: string;
  role: UserRole;
  facilityId: string | null;
}

export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
}

const ACCESS_TOKEN_KEY = 'tc.accessToken';
const REFRESH_TOKEN_KEY = 'tc.refreshToken';
const USER_KEY = 'tc.user';

/** Persists tokens + user after a successful login. */
export function storeSession(session: LoginResponse): void {
  localStorage.setItem(ACCESS_TOKEN_KEY, session.accessToken);
  localStorage.setItem(REFRESH_TOKEN_KEY, session.refreshToken);
  localStorage.setItem(USER_KEY, JSON.stringify(session.user));
}

/** Clears all stored session data. */
export function clearSession(): void {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

/** Returns the persisted user, or null if not logged in / malformed. */
export function getStoredUser(): AuthUser | null {
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

/** The default landing route for each role after login. */
export function defaultRouteForRole(role: UserRole): string {
  return role === 'super_admin' ? '/facilities' : '/dashboard';
}
