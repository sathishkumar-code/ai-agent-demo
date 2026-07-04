import {
  clearSession,
  getAccessToken,
  getRefreshToken,
  redirectToLogin,
  storeAccessToken,
  type LoginResponse,
} from './auth';

/** Thrown when an API request completes with a non-2xx status. */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

const SESSION_EXPIRED_MESSAGE = 'Session expired. Please sign in again.';

/**
 * A single in-flight refresh shared across concurrent 401s. Without this, a
 * burst of requests failing at once would each fire their own refresh; instead
 * they all await the same one. Reset to null once it settles so a later 401 can
 * refresh again.
 */
let refreshPromise: Promise<string> | null = null;

async function performRefresh(): Promise<string> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) {
    throw new ApiError(401, SESSION_EXPIRED_MESSAGE);
  }

  const res = await fetch('/api/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
  });

  const data = (await res.json().catch(() => ({}))) as { accessToken?: string; error?: string };

  if (!res.ok || typeof data.accessToken !== 'string') {
    throw new ApiError(res.status || 401, data.error ?? SESSION_EXPIRED_MESSAGE);
  }

  storeAccessToken(data.accessToken);
  return data.accessToken;
}

/**
 * Exchanges the stored refresh token for a fresh access token via
 * POST /api/auth/refresh, storing the new token. Concurrent callers share one
 * in-flight request. Rejects with an ApiError if no refresh token exists or the
 * server rejects it — the caller should then log the user out.
 */
export function refreshAccessToken(): Promise<string> {
  if (!refreshPromise) {
    refreshPromise = performRefresh();
    // Clear the shared slot once settled (either way) so the next 401 can retry.
    // The trailing catch keeps this bookkeeping chain from surfacing as an
    // unhandled rejection; the original promise still rejects for real callers.
    void refreshPromise.catch(() => undefined).finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

/** Issues a fetch with the current access token attached as a Bearer header. */
function fetchWithAuth(input: string, init: RequestInit): Promise<Response> {
  const accessToken = getAccessToken();
  const headers = new Headers(init.headers);
  if (accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }
  return fetch(input, { ...init, headers });
}

/**
 * Authenticated fetch wrapper. Attaches the access token, and on a 401 attempts
 * a single silent refresh and retries the original request once. If the refresh
 * itself fails, the session is cleared and the browser is redirected to /login.
 * Use this for every authenticated API call so session persistence "just works"
 * across the 7-day refresh window.
 */
export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetchWithAuth(input, init);
  if (res.status !== 401) {
    return res;
  }

  // The access token was rejected (typically expired). Try one silent refresh.
  try {
    await refreshAccessToken();
  } catch {
    clearSession();
    redirectToLogin();
    throw new ApiError(401, SESSION_EXPIRED_MESSAGE);
  }

  // Refresh succeeded — retry the original request with the new access token.
  return fetchWithAuth(input, init);
}

/**
 * Calls POST /api/auth/logout to invalidate the refresh token server-side. This
 * is a plain, best-effort fetch — deliberately NOT routed through apiFetch, so a
 * rejected/expired access token does not trigger the silent-refresh machinery.
 * It never throws: the caller clears local session state regardless of whether
 * the server was reachable, so the user is always logged out client-side.
 */
export async function logout(refreshToken: string): Promise<void> {
  const accessToken = getAccessToken();
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify({ refreshToken }),
    });
  } catch {
    // Network failure is non-fatal: the token still expires within 7 days and
    // the client-side session is cleared by the caller either way.
  }
}

/**
 * Calls POST /api/auth/login. Requests go through the Vite dev proxy (/api →
 * http://localhost:3000). On failure the server's { error } message is surfaced
 * via ApiError so the login page can render it.
 */
export async function login(username: string, password: string): Promise<LoginResponse> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });

  const data = (await res.json().catch(() => ({}))) as Partial<LoginResponse> & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Login failed. Please try again.');
  }

  return data as LoginResponse;
}
