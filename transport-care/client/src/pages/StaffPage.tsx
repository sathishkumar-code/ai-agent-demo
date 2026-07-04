import { useState, type FormEvent } from 'react';
import { getStoredUser } from '../lib/auth';
import { createStaff, type StaffMember, type StaffRole } from '../lib/staff';
import LogoutButton from '../components/LogoutButton';

/** Human-readable labels for the roles an admin can create. */
const ROLE_LABELS: Record<StaffRole, string> = {
  admin: 'Admin',
  case_manager: 'Case Manager',
  driver: 'Driver',
};

/**
 * Admin-only Staff Management page. Renders an "Add Staff" form (name, role,
 * contact info, username, password) that posts to POST /api/staff, plus a table
 * of the staff created in this session — a newly added member appears in the
 * list on submit. The searchable server-backed roster lands in staff-002.
 */
export default function StaffPage() {
  const user = getStoredUser();
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [role, setRole] = useState<StaffRole>('case_manager');
  const [contactInfo, setContactInfo] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  function resetForm(): void {
    setName('');
    setRole('case_manager');
    setContactInfo('');
    setUsername('');
    setPassword('');
    setError('');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const created = await createStaff({ name, role, contactInfo, username, password });
      setStaff((prev) => [created, ...prev]);
      resetForm();
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create staff member.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <div className="flex items-start justify-between">
        <h1 className="text-2xl font-bold text-slate-800">Staff Management</h1>
        <LogoutButton />
      </div>
      <p className="mt-2 text-slate-500">
        Signed in as {user?.name ?? 'unknown'} ({user?.role ?? 'unknown'}).
      </p>

      <div className="mt-6">
        <button
          type="button"
          onClick={() => {
            resetForm();
            setShowForm((open) => !open);
          }}
          className="rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700"
        >
          {showForm ? 'Cancel' : 'Add Staff'}
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="mt-4 max-w-md space-y-4 rounded-lg bg-white p-6 shadow"
        >
          <h2 className="text-lg font-semibold text-slate-800">Add Staff</h2>

          <div>
            <label htmlFor="name" className="block text-sm font-medium text-slate-700">
              Name
            </label>
            <input
              id="name"
              name="name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
              required
            />
          </div>

          <div>
            <label htmlFor="role" className="block text-sm font-medium text-slate-700">
              Role
            </label>
            <select
              id="role"
              name="role"
              value={role}
              onChange={(e) => setRole(e.target.value as StaffRole)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
            >
              <option value="admin">Admin</option>
              <option value="case_manager">Case Manager</option>
              <option value="driver">Driver</option>
            </select>
          </div>

          <div>
            <label htmlFor="contactInfo" className="block text-sm font-medium text-slate-700">
              Contact Info
            </label>
            <input
              id="contactInfo"
              name="contactInfo"
              type="text"
              value={contactInfo}
              onChange={(e) => setContactInfo(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="username" className="block text-sm font-medium text-slate-700">
              Username
            </label>
            <input
              id="username"
              name="username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
              required
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium text-slate-700">
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
              required
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700 disabled:opacity-60"
          >
            {submitting ? 'Adding…' : 'Add Staff'}
          </button>
        </form>
      )}

      <div className="mt-6 overflow-hidden rounded-lg bg-white shadow">
        {staff.length === 0 ? (
          <p className="p-4 text-slate-500">No staff added yet.</p>
        ) : (
          <table className="w-full text-left">
            <thead className="border-b border-slate-200 text-sm text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Role</th>
                <th className="px-4 py-3 font-medium">Username</th>
                <th className="px-4 py-3 font-medium">Contact</th>
                <th className="px-4 py-3 font-medium">Available</th>
              </tr>
            </thead>
            <tbody>
              {staff.map((member) => (
                <tr key={member._id} className="border-b border-slate-100 last:border-0">
                  <td className="px-4 py-3 font-medium text-slate-800">{member.name}</td>
                  <td className="px-4 py-3 text-slate-600">{ROLE_LABELS[member.role]}</td>
                  <td className="px-4 py-3 text-slate-600">{member.username}</td>
                  <td className="px-4 py-3 text-slate-600">{member.contactInfo ?? '—'}</td>
                  <td className="px-4 py-3 text-slate-600">
                    {member.driverProfile ? (member.driverProfile.isAvailable ? 'Yes' : 'No') : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
