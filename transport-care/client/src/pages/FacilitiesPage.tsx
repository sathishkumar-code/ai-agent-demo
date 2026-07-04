import { useEffect, useState, type FormEvent } from 'react';
import { getStoredUser } from '../lib/auth';
import { createFacility, listFacilities, type Facility } from '../lib/facilities';
import LogoutButton from '../components/LogoutButton';

/**
 * Super_admin landing page. Lists facilities and provides an "Add Facility" form
 * that creates one via POST /api/facilities; on success the new facility is
 * prepended to the list. The searchable list view is expanded in facility-002.
 */
export default function FacilitiesPage() {
  const user = getStoredUser();
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listFacilities()
      .then((list) => {
        if (!cancelled) setFacilities(list);
      })
      .catch(() => {
        // A load failure leaves the list empty; creating still works. The
        // dedicated list/search view (facility-002) handles richer states.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function resetForm(): void {
    setName('');
    setAddress('');
    setPhone('');
    setError('');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const facility = await createFacility({
        name,
        address,
        phone: phone.trim() ? phone : undefined,
      });
      setFacilities((prev) => [facility, ...prev]);
      resetForm();
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create facility.');
    } finally {
      setSubmitting(false);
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

      <div className="mt-6">
        <button
          type="button"
          onClick={() => {
            resetForm();
            setShowForm((open) => !open);
          }}
          className="rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700"
        >
          {showForm ? 'Cancel' : 'Add Facility'}
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="mt-4 max-w-md space-y-4 rounded-lg bg-white p-6 shadow"
        >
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

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700 disabled:opacity-60"
          >
            {submitting ? 'Saving…' : 'Create Facility'}
          </button>
        </form>
      )}

      <ul className="mt-6 space-y-2">
        {facilities.length === 0 ? (
          <li className="text-slate-500">No facilities yet.</li>
        ) : (
          facilities.map((facility) => (
            <li
              key={facility._id}
              className="flex items-center justify-between rounded-md bg-white p-4 shadow"
            >
              <div>
                <p className="font-medium text-slate-800">{facility.name}</p>
                <p className="text-sm text-slate-500">{facility.address}</p>
                {facility.phone && <p className="text-sm text-slate-500">{facility.phone}</p>}
              </div>
              <span className="text-sm capitalize text-slate-600">{facility.status}</span>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
