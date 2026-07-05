import { Types } from 'mongoose';
import type { Request, Response } from 'express';
import { Transport, type TransportAttributes } from '../models/transport';

/**
 * Statuses excluded from the "today's schedule" and "this week's upcoming" cards.
 * A cancelled or rejected request is no longer part of the working schedule, so it
 * is not surfaced in those lists (it still counts in the monthly stats).
 */
const INACTIVE_STATUSES = ['cancelled', 'rejected'] as const;

/**
 * A lean transport whose reference fields have been populated with `{ _id, name }`
 * (or left absent). The base scalar fields keep their stored types.
 */
type PopulatedLeanTransport = Omit<
  TransportAttributes,
  'residentId' | 'transportTypeId' | 'assignedDriverId'
> & {
  _id: Types.ObjectId;
  residentId: unknown;
  transportTypeId: unknown;
  assignedDriverId?: unknown;
  createdAt: Date;
  updatedAt: Date;
};

/** Extracts the id string from a ref that may be a bare ObjectId or a populated doc. */
function refId(ref: unknown): string | undefined {
  if (ref === undefined || ref === null) {
    return undefined;
  }
  if (typeof ref === 'object' && '_id' in (ref as Record<string, unknown>)) {
    return String((ref as { _id: unknown })._id);
  }
  return String(ref);
}

/**
 * Shapes a populated ref into a `{ _id, name }` object, or null when it is
 * absent/unpopulated (e.g. a transport with no assigned driver).
 */
function refNameObject(ref: unknown): { _id: string; name: string } | null {
  if (
    ref &&
    typeof ref === 'object' &&
    '_id' in (ref as Record<string, unknown>) &&
    'name' in (ref as Record<string, unknown>)
  ) {
    const populated = ref as { _id: Types.ObjectId | string; name: string };
    return { _id: String(populated._id), name: populated.name };
  }
  return null;
}

/**
 * Shapes a populated, lean transport into the dashboard card projection — the
 * fields the today/week cards render, with the resident, transport type, and
 * assigned driver names populated (driver null when unassigned). `passwordHash`
 * is never selected on the populated refs, so it cannot leak.
 */
function toDashboardEntry(transport: PopulatedLeanTransport): Record<string, unknown> {
  return {
    _id: String(transport._id),
    facilityId: String(transport.facilityId),
    residentId: refId(transport.residentId),
    resident: refNameObject(transport.residentId),
    transportTypeId: refId(transport.transportTypeId),
    transportType: refNameObject(transport.transportTypeId),
    assignedDriverId: refId(transport.assignedDriverId),
    assignedDriver: refNameObject(transport.assignedDriverId),
    date: transport.date,
    time: transport.time,
    pickupLocation: transport.pickupLocation,
    dropoffLocation: transport.dropoffLocation,
    returnNeeded: transport.returnNeeded,
    returnTime: transport.returnTime,
    outsideAgency: transport.outsideAgency,
    status: transport.status,
    notes: transport.notes,
  };
}

/** Formats a Date as a local `YYYY-MM-DD` string — the shape transports are stored in. */
function dateString(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** Runs the populated find + projection shared by the today and week card queries. */
async function findScheduleEntries(
  filter: Record<string, unknown>,
): Promise<Record<string, unknown>[]> {
  const transports = (await Transport.find(filter)
    .populate('residentId', 'name')
    .populate('transportTypeId', 'name')
    .populate('assignedDriverId', 'name')
    .sort({ date: 1, time: 1 })
    .lean()) as unknown as PopulatedLeanTransport[];
  return transports.map(toDashboardEntry);
}

/**
 * GET /api/dashboard/overview
 *
 * The admin / case-manager dashboard summary (dash-001). The route's authorize
 * guard admits only `admin` and `case_manager` — a resident, driver, or the
 * global super_admin are refused (403 in middleware). Everything is facility-scoped
 * from the authenticated token (never the request), so a staff member only ever
 * sees their own facility's data; the global super_admin has no facilityId and
 * cannot read facility-internal data → 403.
 *
 * Returns:
 * - `pendingApprovals` — the count of resident requests awaiting approval
 *   (status `pending_approval`) in the facility.
 * - `todayTransports` — the facility's active trips (excluding cancelled/rejected)
 *   dated today, sorted by time, with populated resident/type/driver names.
 * - `weekTransports` — the facility's active trips over the next 7 days (after
 *   today), sorted by date then time, populated the same way.
 * - `monthStats` — counts of `scheduled`, `completed`, and `cancelled` trips dated
 *   within the current calendar month.
 *
 * Dates are stored as `YYYY-MM-DD` strings, so the today/range/month filters use
 * plain string comparison (lexicographic order matches chronological order).
 */
export async function dashboardOverview(req: Request, res: Response): Promise<Response> {
  // The acting staff member's facility scopes everything. A facility-scoped user
  // always carries a facilityId; its absence means a mis-scoped caller (the global
  // super_admin, who cannot read facility-internal data).
  const facilityId = req.user?.facilityId;
  if (!facilityId) {
    return res.status(403).json({ error: 'Access denied' });
  }
  const facilityObjectId = new Types.ObjectId(facilityId);

  const now = new Date();
  const today = dateString(now);
  const weekEnd = new Date(now);
  weekEnd.setDate(weekEnd.getDate() + 7);
  const weekEndDate = dateString(weekEnd);
  const monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  // Pending approvals awaiting a staff decision.
  const pendingApprovals = await Transport.countDocuments({
    facilityId: facilityObjectId,
    status: 'pending_approval',
  });

  // Today's active schedule (excludes cancelled/rejected).
  const todayTransports = await findScheduleEntries({
    facilityId: facilityObjectId,
    date: today,
    status: { $nin: INACTIVE_STATUSES },
  });

  // The rest of this week's upcoming active trips — after today, through +7 days.
  const weekTransports = await findScheduleEntries({
    facilityId: facilityObjectId,
    date: { $gt: today, $lte: weekEndDate },
    status: { $nin: INACTIVE_STATUSES },
  });

  // Monthly stats: group this calendar month's trips by status. The regex is
  // anchored on the digit-only `YYYY-MM-` prefix, so it is injection-safe.
  const grouped = (await Transport.aggregate([
    {
      $match: {
        facilityId: facilityObjectId,
        date: { $regex: `^${monthPrefix}-` },
      },
    },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ])) as { _id: string; count: number }[];

  const countByStatus = new Map(grouped.map((g) => [g._id, g.count]));
  const monthStats = {
    scheduled: countByStatus.get('scheduled') ?? 0,
    completed: countByStatus.get('completed') ?? 0,
    cancelled: countByStatus.get('cancelled') ?? 0,
  };

  return res.status(200).json({
    pendingApprovals,
    todayTransports,
    weekTransports,
    monthStats,
  });
}
