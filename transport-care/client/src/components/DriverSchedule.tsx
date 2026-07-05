import { useEffect, useState } from 'react';
import { driverSchedule, type Transport } from '../lib/transports';

/** Formats a Date as a local `YYYY-MM-DD` string (matches the stored trip date). */
function toDateString(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** Today's local date as a `YYYY-MM-DD` string. */
function today(): string {
  return toDateString(new Date());
}

/** Shifts a `YYYY-MM-DD` string by whole days, returning a `YYYY-MM-DD` string. */
function shiftDate(date: string, deltaDays: number): string {
  const base = new Date(`${date}T00:00:00`);
  base.setDate(base.getDate() + deltaDays);
  return toDateString(base);
}

/** Human-readable label for a transport status (e.g. 'in_progress' → 'In Progress'). */
function statusLabel(status: Transport['status']): string {
  return status
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** Compact one-line summary of a trip's medical needs (e.g. "Wheelchair, Oxygen"). */
function medicalNeedsSummary(needs: Transport['medicalNeeds']): string {
  const flags: string[] = [];
  if (needs.wheelchair) flags.push('Wheelchair');
  if (needs.oxygen) flags.push('Oxygen');
  flags.push(
    needs.ambulatoryStatus
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' '),
  );
  if (needs.specialInstructions) flags.push(needs.specialInstructions);
  return flags.join(', ');
}

/**
 * The driver's daily schedule (driver-001). Shows the transports assigned to the
 * logged-in driver for a single day — defaulting to today — sorted by time
 * ascending, each row listing the resident, transport type, time, pickup,
 * drop-off, medical needs, status, and notes. Previous/Next day buttons and a date
 * picker navigate between days; the server is re-queried whenever the date changes.
 */
export default function DriverSchedule() {
  const [date, setDate] = useState<string>(today());
  const [transports, setTransports] = useState<Transport[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    driverSchedule(date)
      .then((list) => {
        if (cancelled) return;
        setTransports(list);
      })
      .catch((err) => {
        if (cancelled) return;
        setTransports([]);
        setError(err instanceof Error ? err.message : 'Failed to load your schedule.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [date]);

  return (
    <section className="mt-8">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-semibold text-slate-800">My Schedule</h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setDate((d) => shiftDate(d, -1))}
            className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100"
          >
            Previous day
          </button>
          <input
            type="date"
            aria-label="Schedule date"
            value={date}
            onChange={(e) => setDate(e.target.value || today())}
            className="rounded-md border border-slate-300 px-3 py-1 text-slate-900 focus:border-slate-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setDate((d) => shiftDate(d, 1))}
            className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100"
          >
            Next day
          </button>
          <button
            type="button"
            onClick={() => setDate(today())}
            className="rounded-md border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100"
          >
            Today
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-4 text-sm text-red-600">
          {error}
        </p>
      )}

      <div className="mt-4 overflow-hidden rounded-lg bg-white shadow">
        {loading ? (
          <p className="p-4 text-slate-500">Loading…</p>
        ) : transports.length === 0 ? (
          <p className="p-4 text-slate-500">No transports scheduled for this day.</p>
        ) : (
          <table className="w-full text-left">
            <thead className="border-b border-slate-200 text-sm text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Time</th>
                <th className="px-4 py-3 font-medium">Resident</th>
                <th className="px-4 py-3 font-medium">Type</th>
                <th className="px-4 py-3 font-medium">Pickup</th>
                <th className="px-4 py-3 font-medium">Dropoff</th>
                <th className="px-4 py-3 font-medium">Medical Needs</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Notes</th>
              </tr>
            </thead>
            <tbody>
              {transports.map((transport) => (
                <tr key={transport._id} className="border-b border-slate-100 last:border-0">
                  <td className="px-4 py-3 font-medium text-slate-800">{transport.time}</td>
                  <td className="px-4 py-3 text-slate-600">
                    {transport.resident?.name ?? '—'}
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {transport.transportType?.name ?? '—'}
                  </td>
                  <td className="px-4 py-3 text-slate-600">{transport.pickupLocation}</td>
                  <td className="px-4 py-3 text-slate-600">{transport.dropoffLocation}</td>
                  <td className="px-4 py-3 text-slate-600">
                    {medicalNeedsSummary(transport.medicalNeeds)}
                  </td>
                  <td className="px-4 py-3 text-slate-600">{statusLabel(transport.status)}</td>
                  <td className="px-4 py-3 text-slate-600">{transport.notes || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
