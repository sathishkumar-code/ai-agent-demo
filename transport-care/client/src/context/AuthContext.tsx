import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { logout as invalidateServerSession } from '../lib/api';
import { connectSocket, disconnectSocket } from '../lib/socket';
import {
  clearSession as clearStoredSession,
  getRefreshToken,
  loadPersistedUser,
  storeSession,
  type AuthUser,
  type LoginResponse,
} from '../lib/auth';

interface AuthContextValue {
  /** The currently authenticated user, or null when logged out. */
  user: AuthUser | null;
  /** Persists a login response and updates the in-memory user state. */
  setSession: (session: LoginResponse) => void;
  /** Clears the stored session and resets the user state. */
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Holds the authenticated user in React state so route guards re-render when
 * auth changes. State is seeded from localStorage on mount so a page reload —
 * or reopening the tab within the 7-day refresh window — keeps the user signed
 * in. If the refresh token is gone, the seed is null and guards send them to
 * /login.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(() => loadPersistedUser());

  // Keep the real-time connection in lockstep with auth: open a socket whenever
  // a user is signed in (including a session restored from storage on load) and
  // close it on logout. Runs on mount and whenever the user changes.
  useEffect(() => {
    if (user) {
      connectSocket();
    } else {
      disconnectSocket();
    }
  }, [user]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      setSession(session: LoginResponse) {
        storeSession(session);
        setUser(session.user);
      },
      logout() {
        // Invalidate the refresh token server-side (best-effort, fire-and-forget)
        // before clearing local state so a stolen token cannot be refreshed.
        const refreshToken = getRefreshToken();
        if (refreshToken) {
          void invalidateServerSession(refreshToken);
        }
        clearStoredSession();
        setUser(null);
      },
    }),
    [user],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Reads the auth context. Throws if used outside an AuthProvider. */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
