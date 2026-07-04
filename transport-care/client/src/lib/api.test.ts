import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { apiFetch, refreshAccessToken, ApiError } from './api';
import * as authLib from './auth';
import { storeSession, getAccessToken } from './auth';

/**
 * Covers auth-003's client-side response interceptor: a 401 triggers a single
 * silent refresh, the original request is retried with the new access token,
 * and a failed refresh clears the session and redirects to /login. These are
 * the unit-level equivalents of verification step 4 (silent refresh on an API
 * call) and the "redirect to /login only if refresh also fails" note.
 */

/** Builds a minimal Response-like object for the mocked fetch. */
function mockResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response;
}

describe('apiFetch response interceptor', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let redirectSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    // Spy on the redirect so we don't trigger a real jsdom navigation.
    redirectSpy = vi.spyOn(authLib, 'redirectToLogin').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function seedSession() {
    storeSession({
      accessToken: 'old.access',
      refreshToken: 'valid.refresh',
      user: { id: 'u1', name: 'Ann Admin', role: 'admin', facilityId: 'f1' },
    });
  }

  it('attaches the access token as a Bearer header', async () => {
    seedSession();
    fetchMock.mockResolvedValueOnce(mockResponse(200, { ok: true }));

    await apiFetch('/api/facilities');

    const [, init] = fetchMock.mock.calls[0];
    const headers = new Headers((init as RequestInit).headers);
    expect(headers.get('Authorization')).toBe('Bearer old.access');
  });

  it('silently refreshes and retries the original request on a 401', async () => {
    seedSession();
    fetchMock
      // 1st: original request rejected — access token expired.
      .mockResolvedValueOnce(mockResponse(401, { error: 'Authentication required' }))
      // 2nd: the refresh call succeeds with a new access token.
      .mockResolvedValueOnce(mockResponse(200, { accessToken: 'new.access' }))
      // 3rd: the retried original request now succeeds.
      .mockResolvedValueOnce(mockResponse(200, { data: 'ok' }));

    const res = await apiFetch('/api/facilities');

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // The refresh call carried the stored refresh token.
    const [refreshUrl, refreshInit] = fetchMock.mock.calls[1];
    expect(refreshUrl).toBe('/api/auth/refresh');
    expect(JSON.parse((refreshInit as RequestInit).body as string)).toEqual({
      refreshToken: 'valid.refresh',
    });

    // The new access token was persisted and used on the retry.
    expect(getAccessToken()).toBe('new.access');
    const retryHeaders = new Headers((fetchMock.mock.calls[2][1] as RequestInit).headers);
    expect(retryHeaders.get('Authorization')).toBe('Bearer new.access');

    // No redirect happened — the user stayed logged in.
    expect(redirectSpy).not.toHaveBeenCalled();
  });

  it('clears the session and redirects to /login when refresh is rejected', async () => {
    seedSession();
    fetchMock
      .mockResolvedValueOnce(mockResponse(401, { error: 'Authentication required' }))
      // Refresh itself fails (e.g. refresh token expired).
      .mockResolvedValueOnce(mockResponse(401, { error: 'Invalid or expired refresh token' }));

    await expect(apiFetch('/api/facilities')).rejects.toBeInstanceOf(ApiError);

    expect(localStorage.getItem('tc.accessToken')).toBeNull();
    expect(localStorage.getItem('tc.refreshToken')).toBeNull();
    expect(localStorage.getItem('tc.user')).toBeNull();
    expect(redirectSpy).toHaveBeenCalledTimes(1);
    // Only the original request + the failed refresh — no retry.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not attempt a refresh when there is no refresh token', async () => {
    // Access token present but refresh token missing — nothing to refresh with.
    localStorage.setItem('tc.accessToken', 'old.access');
    fetchMock.mockResolvedValueOnce(mockResponse(401, { error: 'Authentication required' }));

    await expect(apiFetch('/api/facilities')).rejects.toBeInstanceOf(ApiError);

    // No /api/auth/refresh call was made (only the original request).
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(redirectSpy).toHaveBeenCalledTimes(1);
  });

  it('shares a single in-flight refresh across concurrent callers', async () => {
    seedSession();
    let refreshCalls = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/refresh') {
        refreshCalls += 1;
        return mockResponse(200, { accessToken: 'shared.access' });
      }
      // Both original requests 401 first, then succeed on retry.
      return getAccessToken() === 'shared.access'
        ? mockResponse(200, { data: 'ok' })
        : mockResponse(401, { error: 'Authentication required' });
    });

    await Promise.all([apiFetch('/api/a'), apiFetch('/api/b')]);

    // Two 401s occurred but they shared one refresh.
    expect(refreshCalls).toBe(1);
  });
});

describe('refreshAccessToken', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects when no refresh token is stored', async () => {
    await expect(refreshAccessToken()).rejects.toBeInstanceOf(ApiError);
  });
});
