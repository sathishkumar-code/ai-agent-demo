import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import DriverSchedule from './DriverSchedule';
import * as transports from '../lib/transports';
import type { Transport } from '../lib/transports';

/** Builds a Transport with sensible defaults for schedule-rendering tests. */
function trip(overrides: Partial<Transport> & Pick<Transport, '_id' | 'time'>): Transport {
  return {
    facilityId: 'f1',
    residentId: 'r1',
    transportTypeId: 'tt1',
    date: '2026-07-05',
    pickupLocation: 'Sunrise Care',
    dropoffLocation: 'Dr. Smith Office',
    returnNeeded: false,
    outsideAgency: false,
    medicalNeeds: {
      wheelchair: true,
      oxygen: false,
      ambulatoryStatus: 'limited_mobility',
      specialInstructions: 'Bring blanket',
    },
    status: 'scheduled',
    createdBy: 'a1',
    createdAt: '2026-07-04T00:00:00.000Z',
    updatedAt: '2026-07-04T00:00:00.000Z',
    resident: { _id: 'r1', name: 'Alice Resident' },
    transportType: { _id: 'tt1', name: 'Physician Visit' },
    notes: 'Call on arrival',
    ...overrides,
  };
}

/**
 * Covers driver-001 verification step 7 at the component level: the driver's daily
 * schedule shows today's assigned trips (all fields) and the date navigation
 * re-queries the server for another day.
 */
describe('DriverSchedule', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows today assigned transports with all fields on mount', async () => {
    vi.spyOn(transports, 'driverSchedule').mockResolvedValue([
      trip({ _id: 't1', time: '09:00' }),
    ]);

    render(<DriverSchedule />);

    // The list renders the resident, type, time, pickup, dropoff, medical needs,
    // status, and notes.
    expect(await screen.findByText('Alice Resident')).toBeInTheDocument();
    expect(screen.getByText('Physician Visit')).toBeInTheDocument();
    expect(screen.getByText('09:00')).toBeInTheDocument();
    expect(screen.getByText('Dr. Smith Office')).toBeInTheDocument();
    expect(screen.getByText('Scheduled')).toBeInTheDocument();
    expect(screen.getByText('Call on arrival')).toBeInTheDocument();
    // Medical needs are summarized into one cell.
    expect(screen.getByText(/Wheelchair/)).toBeInTheDocument();
    expect(screen.getByText(/Bring blanket/)).toBeInTheDocument();

    // Loaded once for the initial (today) date.
    expect(transports.driverSchedule).toHaveBeenCalledTimes(1);
  });

  it('renders the trips in the order the server returns (chronological)', async () => {
    vi.spyOn(transports, 'driverSchedule').mockResolvedValue([
      trip({ _id: 't1', time: '09:00' }),
      trip({ _id: 't2', time: '14:00', resident: { _id: 'r2', name: 'Mabel Resident' } }),
    ]);

    render(<DriverSchedule />);

    await screen.findByText('Alice Resident');
    const times = screen.getAllByText(/^\d{2}:\d{2}$/).map((el) => el.textContent);
    expect(times).toEqual(['09:00', '14:00']);
  });

  it('re-queries the server when the date is changed (date navigation works)', async () => {
    const spy = vi
      .spyOn(transports, 'driverSchedule')
      .mockResolvedValue([trip({ _id: 't1', time: '09:00' })]);

    render(<DriverSchedule />);

    await screen.findByText('Alice Resident');
    const firstDate = spy.mock.calls[0][0];

    fireEvent.click(screen.getByRole('button', { name: 'Next day' }));

    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    const secondDate = spy.mock.calls[1][0];
    expect(secondDate).not.toBe(firstDate);
  });

  it('shows an empty-state message when there are no trips', async () => {
    vi.spyOn(transports, 'driverSchedule').mockResolvedValue([]);

    render(<DriverSchedule />);

    expect(
      await screen.findByText('No transports scheduled for this day.'),
    ).toBeInTheDocument();
  });

  it('surfaces the server error message', async () => {
    vi.spyOn(transports, 'driverSchedule').mockRejectedValue(new Error('Access denied'));

    render(<DriverSchedule />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Access denied');
  });
});
