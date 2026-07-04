import { useEffect, useState, type FormEvent } from 'react';
import { getStoredUser } from '../lib/auth';
import {
  createStaff,
  listStaff,
  setDriverAvailability,
  updateStaff,
  type StaffMember,
  type StaffRole,
} from '../lib/staff';
import LogoutButton from '../components/LogoutButton';

/** Human-readable labels for the roles an admin can create. */
const ROLE_LABELS: Record<StaffRole, string> = {
  admin: 'Admin',
  case_manager: 'Case Manager',
  driver: 'Driver',
};

/**
 * Admin-only Staff Management page. Renders an "Add Staff" form (name, role,
 * contact info, username, password) that posts to POST /api/staff, plus the
 * facility's staff roster loaded from GET /api/staff. A search box (name,
 * case-insensitive) and a role dropdown re-query the server; a newly added
 * member also appears in the list on submit.
 */
export default function StaffPage() {
  const user = getStoredUser();
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<StaffRole | ''>('');
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [role, setRole] = useState<StaffRole>('case_manager');
  const [contactInfo, setContactInfo] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Inline edit (staff-003): the member currently being edited, plus its fields.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<StaffRole>('case_manager');
  const [editContactInfo, setEditContactInfo] = useState('');
  const [editError, setEditError] = useState('');
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  // Errors from row-level actions (availability toggle) surface in a page-level
  // banner, since the Add Staff form's own alert may be closed at the time.
  const [rowError, setRowError] = useState('');

  // Load (and re-query) the facility roster whenever the filters change.
  useEffect(() => {
    let cancelled = false;
    listStaff({ search, role: roleFilter || undefined })
      .then((list) => {
        if (!cancelled) setStaff(list);
      })
      .catch(() => {
        // A load failure leaves the list empty; adding still works.
        if (!cancelled) setStaff([]);
      });
    return () => {
      cancelled = true;
    };
  }, [search, roleFilter]);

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

  /** Opens the inline edit form for a member, prefilled with their current values. */
  function startEdit(member: StaffMember): void {
    setEditingId(member._id);
    setEditName(member.name);
    setEditRole(member.role);
    setEditContactInfo(member.contactInfo ?? '');
    setEditError('');
  }

  function cancelEdit(): void {
    setEditingId(null);
    setEditError('');
  }

  async function handleEditSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!editingId) return;
    setEditError('');
    setRowBusyId(editingId);
    try {
      const updated = await updateStaff(editingId, {
        name: editName,
        role: editRole,
        contactInfo: editContactInfo,
      });
      setStaff((prev) => prev.map((m) => (m._id === updated._id ? updated : m)));
      setEditingId(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to update staff member.');
    } finally {
      setRowBusyId(null);
    }
  }

  /** Flips a driver's availability, which drives transport-form driver dropdowns. */
  async function handleToggleAvailability(member: StaffMember): Promise<void> {
    if (!member.driverProfile) return;
    setRowError('');
    setRowBusyId(member._id);
    try {
      const updated = await setDriverAvailability(member._id, !member.driverProfile.isAvailable);
      setStaff((prev) => prev.map((m) => (m._id === updated._id ? updated : m)));
    } catch (err) {
      setRowError(err instanceof Error ? err.message : 'Failed to update availability.');
    } finally {
      setRowBusyId(null);
    }
  }

  /** Flips a member's status between active and inactive. */
  async function handleToggleStatus(member: StaffMember): Promise<void> {
    setError('');
    setRowBusyId(member._id);
    const nextStatus = member.status === 'active' ? 'inactive' : 'active';
    try {
      const updated = await updateStaff(member._id, { status: nextStatus });
      setStaff((prev) => prev.map((m) => (m._id === updated._id ? updated : m)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update staff member.');
    } finally {
      setRowBusyId(null);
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

      <div className="mt-6 flex flex-wrap items-center gap-4">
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
        <input
          type="search"
          aria-label="Search staff"
          placeholder="Search staff by name…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full max-w-xs rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
        />
        <select
          aria-label="Filter by role"
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value as StaffRole | '')}
          className="rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
        >
          <option value="">All roles</option>
          <option value="admin">Admin</option>
          <option value="case_manager">Case Manager</option>
          <option value="driver">Driver</option>
        </select>
      </div>

      {rowError && (
        <p role="alert" className="mt-4 text-sm text-red-600">
          {rowError}
        </p>
      )}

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

      {editingId && (
        <form
          onSubmit={handleEditSubmit}
          className="mt-4 max-w-md space-y-4 rounded-lg bg-white p-6 shadow"
        >
          <h2 className="text-lg font-semibold text-slate-800">Edit Staff</h2>

          <div>
            <label htmlFor="edit-name" className="block text-sm font-medium text-slate-700">
              Name
            </label>
            <input
              id="edit-name"
              name="edit-name"
              type="text"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
              required
            />
          </div>

          <div>
            <label htmlFor="edit-role" className="block text-sm font-medium text-slate-700">
              Role
            </label>
            <select
              id="edit-role"
              name="edit-role"
              value={editRole}
              onChange={(e) => setEditRole(e.target.value as StaffRole)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
            >
              <option value="admin">Admin</option>
              <option value="case_manager">Case Manager</option>
              <option value="driver">Driver</option>
            </select>
          </div>

          <div>
            <label htmlFor="edit-contactInfo" className="block text-sm font-medium text-slate-700">
              Contact Info
            </label>
            <input
              id="edit-contactInfo"
              name="edit-contactInfo"
              type="text"
              value={editContactInfo}
              onChange={(e) => setEditContactInfo(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
            />
          </div>

          {editError && (
            <p role="alert" className="text-sm text-red-600">
              {editError}
            </p>
          )}

          <div className="flex gap-3">
            <button
              type="submit"
              disabled={rowBusyId === editingId}
              className="rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700 disabled:opacity-60"
            >
              {rowBusyId === editingId ? 'Saving…' : 'Save Changes'}
            </button>
            <button
              type="button"
              onClick={cancelEdit}
              className="rounded-md border border-slate-300 px-4 py-2 font-medium text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="mt-6 overflow-hidden rounded-lg bg-white shadow">
        {staff.length === 0 ? (
          <p className="p-4 text-slate-500">
            {search.trim() || roleFilter ? 'No staff match your filters.' : 'No staff added yet.'}
          </p>
        ) : (
          <table className="w-full text-left">
            <thead className="border-b border-slate-200 text-sm text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Role</th>
                <th className="px-4 py-3 font-medium">Username</th>
                <th className="px-4 py-3 font-medium">Contact</th>
                <th className="px-4 py-3 font-medium">Available</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {staff.map((member) => {
                const isSelf = member._id === user?.id;
                const busy = rowBusyId === member._id;
                return (
                  <tr key={member._id} className="border-b border-slate-100 last:border-0">
                    <td className="px-4 py-3 font-medium text-slate-800">{member.name}</td>
                    <td className="px-4 py-3 text-slate-600">{ROLE_LABELS[member.role]}</td>
                    <td className="px-4 py-3 text-slate-600">{member.username}</td>
                    <td className="px-4 py-3 text-slate-600">{member.contactInfo ?? '—'}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {member.driverProfile ? (
                        <div className="flex items-center gap-2">
                          <span>{member.driverProfile.isAvailable ? 'Yes' : 'No'}</span>
                          <button
                            type="button"
                            onClick={() => handleToggleAvailability(member)}
                            disabled={busy}
                            title={`Toggle availability for ${member.name}`}
                            className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                          >
                            {member.driverProfile.isAvailable ? 'Mark unavailable' : 'Mark available'}
                          </button>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{member.status}</td>
                    <td className="px-4 py-3">
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => startEdit(member)}
                          className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleStatus(member)}
                          disabled={busy || (isSelf && member.status === 'active')}
                          title={
                            isSelf && member.status === 'active'
                              ? 'You cannot deactivate yourself'
                              : undefined
                          }
                          className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                        >
                          {member.status === 'active' ? 'Deactivate' : 'Activate'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
