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
  /** Facility display name for the app-shell header (layout-001). Null/absent for super_admin. */
  facilityName?: string | null;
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

/** Overwrites just the access token after a silent refresh. */
export function storeAccessToken(accessToken: string): void {
  localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
}

/** Clears all stored session data. */
export function clearSession(): void {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

/** The current access token, or null. Expires after 15 min server-side. */
export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}

/** The current refresh token, or null. Defines the 7-day session window. */
export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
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

/**
 * Loads the persisted user for the initial auth state on app start. A session
 * only counts as active while a refresh token is present — that token defines
 * the 7-day window. If it has been cleared (e.g. logout, or wiped from storage)
 * the user is treated as logged out even if a stale user object lingers, so the
 * next protected route sends them to /login. The access token may be expired
 * here; the response interceptor silently refreshes it on the first API call.
 */
export function loadPersistedUser(): AuthUser | null {
  if (!getRefreshToken()) return null;
  return getStoredUser();
}

/**
 * Sends the browser to the login page after an unrecoverable auth failure
 * (refresh rejected). A full-page navigation guarantees all in-memory auth
 * state is reset regardless of where the failing request originated.
 */
export function redirectToLogin(): void {
  if (typeof window !== 'undefined') {
    window.location.assign('/login');
  }
}

/** The default landing route for each role after login. */
export function defaultRouteForRole(role: UserRole): string {
  return role === 'super_admin' ? '/facilities' : '/dashboard';
}
