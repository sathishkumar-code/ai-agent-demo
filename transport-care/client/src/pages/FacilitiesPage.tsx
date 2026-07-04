import { useEffect, useState, type FormEvent } from 'react';
import { getStoredUser } from '../lib/auth';
import {
  createFacility,
  createFacilityAdmin,
  listFacilities,
  updateFacility,
  type Facility,
} from '../lib/facilities';
import LogoutButton from '../components/LogoutButton';

/**
 * Super_admin landing page. Renders a searchable table of facilities (name,
 * address, phone, status) with per-row Edit and Deactivate/Activate actions,
 * plus an "Add Facility" form. Creating posts to POST /api/facilities; editing
 * and status changes go through PUT /api/facilities/:id. Typing in the search
 * box re-queries the server with a `?search=` filter (name, case-insensitive).
 */
export default function FacilitiesPage() {
  const user = getStoredUser();
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [rowError, setRowError] = useState('');

  // "Create Admin" form state — scoped to the facility whose admin is being added.
  const [adminFacility, setAdminFacility] = useState<Facility | null>(null);
  const [adminName, setAdminName] = useState('');
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminError, setAdminError] = useState('');
  const [adminSubmitting, setAdminSubmitting] = useState(false);
  const [adminSuccess, setAdminSuccess] = useState('');

  useEffect(() => {
    let cancelled = false;
    listFacilities(search)
      .then((list) => {
        if (!cancelled) setFacilities(list);
      })
      .catch(() => {
        // A load failure leaves the list empty; creating still works.
        if (!cancelled) setFacilities([]);
      });
    return () => {
      cancelled = true;
    };
  }, [search]);

  function resetForm(): void {
    setName('');
    setAddress('');
    setPhone('');
    setError('');
    setEditingId(null);
  }

  function openCreateForm(): void {
    resetForm();
    setShowForm((open) => !open);
  }

  function openEditForm(facility: Facility): void {
    setEditingId(facility._id);
    setName(facility.name);
    setAddress(facility.address);
    setPhone(facility.phone ?? '');
    setError('');
    setRowError('');
    setShowForm(true);
  }

  function replaceFacility(updated: Facility): void {
    setFacilities((prev) => prev.map((f) => (f._id === updated._id ? updated : f)));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (editingId) {
        const updated = await updateFacility(editingId, {
          name,
          address,
          phone: phone.trim(),
        });
        replaceFacility(updated);
      } else {
        const facility = await createFacility({
          name,
          address,
          phone: phone.trim() ? phone : undefined,
        });
        setFacilities((prev) => [facility, ...prev]);
      }
      resetForm();
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save facility.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleStatus(facility: Facility): Promise<void> {
    setRowError('');
    const nextStatus = facility.status === 'active' ? 'inactive' : 'active';
    try {
      const updated = await updateFacility(facility._id, { status: nextStatus });
      replaceFacility(updated);
    } catch (err) {
      setRowError(err instanceof Error ? err.message : 'Failed to update status.');
    }
  }

  function openAdminForm(facility: Facility): void {
    setAdminFacility(facility);
    setAdminName('');
    setAdminUsername('');
    setAdminPassword('');
    setAdminError('');
    setAdminSuccess('');
  }

  async function handleAdminSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!adminFacility) return;
    setAdminError('');
    setAdminSuccess('');
    setAdminSubmitting(true);
    try {
      const admin = await createFacilityAdmin(adminFacility._id, {
        name: adminName,
        username: adminUsername,
        password: adminPassword,
      });
      setAdminSuccess(`Admin ${admin.name} created for ${adminFacility.name}.`);
      setAdminFacility(null);
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'Failed to create admin.');
    } finally {
      setAdminSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <div className="flex items-start justify-between">
        <h1 className="text-2xl font-bold text-slate-800">Facilities</h1>
        <LogoutButton />
      </div>
      <p className="mt-2 text-slate-500">
        Signed in as {user?.name ?? 'unknown'} ({user?.role ?? 'unknown'}).
      </p>

      <div className="mt-6 flex items-center gap-4">
        <button
          type="button"
          onClick={openCreateForm}
          className="rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700"
        >
          {showForm && !editingId ? 'Cancel' : 'Add Facility'}
        </button>
        <input
          type="search"
          aria-label="Search facilities"
          placeholder="Search facilities by name…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full max-w-xs rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
        />
      </div>

      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="mt-4 max-w-md space-y-4 rounded-lg bg-white p-6 shadow"
        >
          <h2 className="text-lg font-semibold text-slate-800">
            {editingId ? 'Edit Facility' : 'Add Facility'}
          </h2>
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
            <label htmlFor="address" className="block text-sm font-medium text-slate-700">
              Address
            </label>
            <input
              id="address"
              name="address"
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
              required
            />
          </div>

          <div>
            <label htmlFor="phone" className="block text-sm font-medium text-slate-700">
              Phone
            </label>
            <input
              id="phone"
              name="phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}

          <div className="flex gap-3">
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700 disabled:opacity-60"
            >
              {submitting ? 'Saving…' : editingId ? 'Save Changes' : 'Create Facility'}
            </button>
            {editingId && (
              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setShowForm(false);
                }}
                className="rounded-md border border-slate-300 px-4 py-2 font-medium text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      )}

      {rowError && (
        <p role="alert" className="mt-4 text-sm text-red-600">
          {rowError}
        </p>
      )}

      {adminSuccess && (
        <p role="status" className="mt-4 text-sm text-green-700">
          {adminSuccess}
        </p>
      )}

      {adminFacility && (
        <form
          onSubmit={handleAdminSubmit}
          className="mt-4 max-w-md space-y-4 rounded-lg bg-white p-6 shadow"
        >
          <h2 className="text-lg font-semibold text-slate-800">
            Create Admin for {adminFacility.name}
          </h2>
          <div>
            <label htmlFor="admin-name" className="block text-sm font-medium text-slate-700">
              Name
            </label>
            <input
              id="admin-name"
              name="admin-name"
              type="text"
              value={adminName}
              onChange={(e) => setAdminName(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
              required
            />
          </div>

          <div>
            <label htmlFor="admin-username" className="block text-sm font-medium text-slate-700">
              Username
            </label>
            <input
              id="admin-username"
              name="admin-username"
              type="text"
              value={adminUsername}
              onChange={(e) => setAdminUsername(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
              required
            />
          </div>

          <div>
            <label htmlFor="admin-password" className="block text-sm font-medium text-slate-700">
              Password
            </label>
            <input
              id="admin-password"
              name="admin-password"
              type="password"
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
              required
            />
          </div>

          {adminError && (
            <p role="alert" className="text-sm text-red-600">
              {adminError}
            </p>
          )}

          <div className="flex gap-3">
            <button
              type="submit"
              disabled={adminSubmitting}
              className="flex-1 rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700 disabled:opacity-60"
            >
              {adminSubmitting ? 'Creating…' : 'Create Admin'}
            </button>
            <button
              type="button"
              onClick={() => setAdminFacility(null)}
              className="rounded-md border border-slate-300 px-4 py-2 font-medium text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="mt-6 overflow-hidden rounded-lg bg-white shadow">
        {facilities.length === 0 ? (
          <p className="p-4 text-slate-500">
            {search.trim() ? 'No facilities match your search.' : 'No facilities yet.'}
          </p>
        ) : (
          <table className="w-full text-left">
            <thead className="border-b border-slate-200 text-sm text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Address</th>
                <th className="px-4 py-3 font-medium">Phone</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {facilities.map((facility) => (
                <tr key={facility._id} className="border-b border-slate-100 last:border-0">
                  <td className="px-4 py-3 font-medium text-slate-800">{facility.name}</td>
                  <td className="px-4 py-3 text-slate-600">{facility.address}</td>
                  <td className="px-4 py-3 text-slate-600">{facility.phone ?? '—'}</td>
                  <td className="px-4 py-3 capitalize text-slate-600">{facility.status}</td>
                  <td className="px-4 py-3">
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => openEditForm(facility)}
                        aria-label={`Edit ${facility.name}`}
                        className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleStatus(facility)}
                        aria-label={`${
                          facility.status === 'active' ? 'Deactivate' : 'Activate'
                        } ${facility.name}`}
                        className={
                          facility.status === 'active'
                            ? 'rounded-md border border-red-300 px-3 py-1 text-sm font-medium text-red-700 hover:bg-red-50'
                            : 'rounded-md border border-green-300 px-3 py-1 text-sm font-medium text-green-700 hover:bg-green-50'
                        }
                      >
                        {facility.status === 'active' ? 'Deactivate' : 'Activate'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openAdminForm(facility)}
                        aria-label={`Create Admin for ${facility.name}`}
                        className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100"
                      >
                        Create Admin
                      </button>
                    </div>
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
