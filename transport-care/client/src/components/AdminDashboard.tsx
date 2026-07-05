import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  getDashboardOverview,
  type DashboardOverview,
  type DashboardTransport,
} from '../lib/dashboard';

/** Human-readable label for a transport status (e.g. 'in_progress' → 'In Progress'). */
function statusLabel(status: string): string {
  return status
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** A compact table of the given trips, or a friendly empty message. */
function ScheduleTable({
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
          <th className="px-4 py-2 font-medium">Resident</th>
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
            <td className="px-4 py-2 font-medium text-slate-800">{t.resident?.name ?? '—'}</td>
            <td className="px-4 py-2 text-slate-600">{t.transportType?.name ?? '—'}</td>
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
 * The admin / case-manager dashboard (dash-001). Loads GET /api/dashboard/overview
 * and renders four sections:
 *
 * - Pending Approvals — a clickable card that deep-links to the transport list
 *   filtered to pending requests (/transports?status=pending_approval).
 * - Today's Schedule — the facility's active trips dated today.
 * - This Week's Upcoming — active trips over the next 7 days.
 * - This Month — counts of scheduled / completed / cancelled trips.
 *
 * All data is facility-scoped server-side; this component only renders it.
 */
export default function AdminDashboard() {
  const [overview, setOverview] = useState<DashboardOverview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    getDashboardOverview()
      .then((data) => {
        if (!cancelled) {
          setOverview(data);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load the dashboard.');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return <p className="mt-6 text-slate-500">Loading dashboard…</p>;
  }

  if (error) {
    return (
      <p role="alert" className="mt-6 text-sm text-red-600">
        {error}
      </p>
    );
  }

  if (!overview) {
    return null;
  }

  const { pendingApprovals, todayTransports, weekTransports, monthStats } = overview;

  return (
    <div className="mt-6 space-y-6">
      {/* Top row: the clickable pending-approvals card plus the monthly stats. */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Link
          to="/transports?status=pending_approval"
          aria-label="Pending Approvals"
          className="rounded-lg bg-amber-500 p-5 text-white shadow transition hover:bg-amber-400"
        >
          <p className="text-sm font-medium text-amber-50">Pending Approvals</p>
          <p className="mt-2 text-4xl font-bold">{pendingApprovals}</p>
          <p className="mt-1 text-xs text-amber-50">View requests →</p>
        </Link>

        <div className="rounded-lg bg-white p-5 shadow">
          <p className="text-sm font-medium text-slate-500">Scheduled (month)</p>
          <p className="mt-2 text-4xl font-bold text-slate-800">{monthStats.scheduled}</p>
        </div>
        <div className="rounded-lg bg-white p-5 shadow">
          <p className="text-sm font-medium text-slate-500">Completed (month)</p>
          <p className="mt-2 text-4xl font-bold text-emerald-600">{monthStats.completed}</p>
        </div>
        <div className="rounded-lg bg-white p-5 shadow">
          <p className="text-sm font-medium text-slate-500">Cancelled (month)</p>
          <p className="mt-2 text-4xl font-bold text-red-600">{monthStats.cancelled}</p>
        </div>
      </div>

      {/* Today's schedule. */}
      <section className="overflow-hidden rounded-lg bg-white shadow">
        <h2 className="border-b border-slate-200 px-4 py-3 text-lg font-semibold text-slate-800">
          Today&apos;s Schedule
        </h2>
        <ScheduleTable
          transports={todayTransports}
          emptyMessage="No transports scheduled for today."
        />
      </section>

      {/* This week's upcoming trips. */}
      <section className="overflow-hidden rounded-lg bg-white shadow">
        <h2 className="border-b border-slate-200 px-4 py-3 text-lg font-semibold text-slate-800">
          This Week&apos;s Upcoming
        </h2>
        <ScheduleTable
          transports={weekTransports}
          emptyMessage="No upcoming transports this week."
        />
      </section>
    </div>
  );
}
