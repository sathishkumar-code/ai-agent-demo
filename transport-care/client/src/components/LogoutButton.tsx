import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

/**
 * Logs the user out and returns them to /login. Clearing the auth context sets
 * `user` to null, so every ProtectedRoute immediately redirects to /login;
 * navigating with `replace` also drops the protected page from history so the
 * browser back button lands on /login rather than a cached protected view.
 */
export default function LogoutButton() {
  const navigate = useNavigate();
  const { logout } = useAuth();

  function handleLogout(): void {
    logout();
    navigate('/login', { replace: true });
  }

  return (
    <button
      type="button"
      onClick={handleLogout}
      className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
    >
      Log out
    </button>
  );
}
