import type { Request, Response } from 'express';
import { Facility } from '../models/facility';

/** Escapes regex metacharacters so a raw search string can't crash or ReDoS the query. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * GET /api/facilities
 *
 * Lists all facilities (super_admin only, enforced by the route's authorize
 * guard). Facilities are global entities, so there is deliberately no facilityId
 * scoping — this is the super_admin's out-of-facility management surface.
 *
 * An optional `?search=` query filters by name, case-insensitively, using a
 * Mongoose regex ({ name: { $regex: search, $options: 'i' } }). The search
 * string is regex-escaped so metacharacters match literally. Results are sorted
 * by name for a stable listing.
 */
export async function listFacilities(req: Request, res: Response): Promise<Response> {
  const { search } = req.query;

  const filter =
    typeof search === 'string' && search.trim()
      ? { name: { $regex: escapeRegExp(search.trim()), $options: 'i' } }
      : {};

  const facilities = await Facility.find(filter).sort({ name: 1 });

  return res.status(200).json(facilities);
}

/**
 * POST /api/facilities
 *
 * Creates a facility. Restricted to super_admin by the route's authorize guard.
 * Facilities are global entities (they define the facility scope for everyone
 * else), so there is deliberately no facilityId scoping here — this is the
 * super_admin's out-of-facility management surface.
 *
 * - `name` and `address` are required; a missing or blank value returns 400.
 * - `phone` is optional.
 * - New facilities always start `active`; the client cannot set the status here.
 */
export async function createFacility(req: Request, res: Response): Promise<Response> {
  const { name, address, phone } = req.body ?? {};

  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Name is required' });
  }

  if (typeof address !== 'string' || !address.trim()) {
    return res.status(400).json({ error: 'Address is required' });
  }

  const facility = await Facility.create({
    name: name.trim(),
    address: address.trim(),
    phone: typeof phone === 'string' ? phone.trim() : undefined,
    status: 'active',
  });

  return res.status(201).json(facility);
}
