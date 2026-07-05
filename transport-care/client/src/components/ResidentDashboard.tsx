import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  getResidentDashboard,
  type DashboardTransport,
  type ResidentDashboard as ResidentDashboardData,
} from '../lib/dashboard';

/** Human-readable label for a transport status (e.g. 'in_progress' → 'In Progress'). */
function statusLabel(status: string): string {
  return status
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** A compact table of the resident's own trips, or a friendly empty message. */
function TransportTable({
  transports,
  emptyMessage,
}: {
  transports: DashboardTransport[];
  emptyMessage: string;
}) {
  if (transports.length === 0) {
    return <p className="p-4 text-sm text-slate-500">{emptyMessage}</p>;
  }
  return (
    <table className="w-full text-left text-sm">
      <thead className="border-b border-slate-200 text-xs text-slate-500">
        <tr>
          <th className="px-4 py-2 font-medium">Date</th>
          <th className="px-4 py-2 font-medium">Time</th>
          <th className="px-4 py-2 font-medium">Type</th>
          <th className="px-4 py-2 font-medium">Driver</th>
          <th className="px-4 py-2 font-medium">Status</th>
        </tr>
      </thead>
      <tbody>
        {transports.map((t) => (
          <tr key={t._id} className="border-b border-slate-100 last:border-0">
            <td className="px-4 py-2 text-slate-600">{t.date}</td>
            <td className="px-4 py-2 text-slate-600">{t.time}</td>
            <td className="px-4 py-2 font-medium text-slate-800">
              {t.transportType?.name ?? '—'}
            </td>
            <td className="px-4 py-2 text-slate-600">
              {t.assignedDriver?.name ?? (t.outsideAgency ? 'Outside agency' : '—')}
            </td>
            <td className="px-4 py-2 text-slate-600">{statusLabel(t.status)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The resident's own dashboard (dash-002). Loads GET /api/dashboard/resident and
 * renders three things:
 *
 * - A prominent "New Transport Request" button that navigates to the create form
 *   (the transports page, where residents open a request).
 * - Upcoming Transports — the resident's approved/scheduled trips dated today or
 *   later.
 * - Recent Requests — the resident's last 10 requests, newest first.
 *
 * All data is scoped to the logged-in resident server-side; this component only
 * renders it.
 */
export default function ResidentDashboard() {
  const [data, setData] = useState<ResidentDashboardData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    getResidentDashboard()
      .then((result) => {
        if (!cancelled) {
          setData(result);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load your dashboard.');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="mt-6 space-y-6">
      {/* Prominent call to action: book a new transport. */}
      <Link
        to="/transports"
        className="inline-block rounded-lg bg-emerald-600 px-6 py-3 text-base font-semibold text-white shadow transition hover:bg-emerald-500"
      >
        New Transport Request
      </Link>

      {loading && <p className="text-slate-500">Loading your dashboard…</p>}

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      {!loading && !error && data && (
        <>
          {/* Upcoming trips. */}
          <section className="overflow-hidden rounded-lg bg-white shadow">
            <h2 className="border-b border-slate-200 px-4 py-3 text-lg font-semibold text-slate-800">
              Upcoming Transports
            </h2>
            <TransportTable
              transports={data.upcomingTransports}
              emptyMessage="You have no upcoming transports."
            />
          </section>

          {/* Recent request history. */}
          <section className="overflow-hidden rounded-lg bg-white shadow">
            <h2 className="border-b border-slate-200 px-4 py-3 text-lg font-semibold text-slate-800">
              Recent Requests
            </h2>
            <TransportTable
              transports={data.recentRequests}
              emptyMessage="You have not made any requests yet."
            />
          </section>
        </>
      )}
    </div>
  );
}
