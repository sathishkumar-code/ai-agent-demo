import type { LoginResponse } from './auth';

/** Thrown when an API request completes with a non-2xx status. */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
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
