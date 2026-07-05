import { ApiError, apiFetch } from './api';
import type { TransportStatus } from './transports';

/** A reference populated with its name by the dashboard endpoint. */
export interface PopulatedRef {
  _id: string;
  name: string;
}

/**
 * A transport as returned by the dashboard's today/week card lists (dash-001).
 * A trimmed projection carrying the fields the cards render, with the resident,
 * transport type, and assigned driver names populated (driver null when
 * unassigned).
 */
export interface DashboardTransport {
  _id: string;
  facilityId: string;
  residentId?: string;
  transportTypeId?: string;
  assignedDriverId?: string;
  resident: PopulatedRef | null;
  transportType: PopulatedRef | null;
  assignedDriver: PopulatedRef | null;
  date: string;
  time: string;
  pickupLocation: string;
  dropoffLocation: string;
  returnNeeded: boolean;
  returnTime?: string;
  outsideAgency: boolean;
  status: TransportStatus;
  notes?: string;
}

/** Counts of trips by status within the current month (dash-001). */
export interface MonthStats {
  scheduled: number;
  completed: number;
  cancelled: number;
}

/** The admin / case-manager dashboard summary (dash-001). */
export interface DashboardOverview {
  pendingApprovals: number;
  todayTransports: DashboardTransport[];
  weekTransports: DashboardTransport[];
  monthStats: MonthStats;
}

/**
 * GET /api/dashboard/overview — the admin / case-manager dashboard summary
 * (dash-001): the pending-approval count, today's schedule, this week's upcoming
 * trips, and this month's status stats, all facility-scoped server-side. Surfaces
 * the server's error message via ApiError.
 */
export async function getDashboardOverview(): Promise<DashboardOverview> {
  const res = await apiFetch('/api/dashboard/overview');
  const data = (await res.json().catch(() => ({}))) as DashboardOverview & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to load the dashboard.');
  }

  return data;
}

/** The resident's own dashboard (dash-002). */
export interface ResidentDashboard {
  /** Approved/scheduled trips dated today or later, soonest first. */
  upcomingTransports: DashboardTransport[];
  /** The resident's last 10 requests (any status), newest first. */
  recentRequests: DashboardTransport[];
}

/**
 * GET /api/dashboard/resident — the resident's own dashboard (dash-002): their
 * upcoming approved/scheduled trips and their last 10 requests, scoped to the
 * logged-in resident server-side. Surfaces the server's error message via
 * ApiError.
 */
export async function getResidentDashboard(): Promise<ResidentDashboard> {
  const res = await apiFetch('/api/dashboard/resident');
  const data = (await res.json().catch(() => ({}))) as ResidentDashboard & { error?: string };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Failed to load your dashboard.');
  }

  return data;
}
