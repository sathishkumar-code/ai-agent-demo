import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminDashboard from './AdminDashboard';
import type { DashboardOverview, DashboardTransport } from '../lib/dashboard';

// The dashboard API is mocked so the component's fetch is observable without a
// live server.
const { getDashboardOverviewMock } = vi.hoisted(() => ({
  getDashboardOverviewMock: vi.fn(),
}));

vi.mock('../lib/dashboard', () => ({
  getDashboardOverview: getDashboardOverviewMock,
}));

function makeTransport(overrides: Partial<DashboardTransport> = {}): DashboardTransport {
  return {
    _id: 't1',
    facilityId: 'f1',
    residentId: 'r1',
    transportTypeId: 'tt1',
    assignedDriverId: 'd1',
    resident: { _id: 'r1', name: 'Alice Resident' },
    transportType: { _id: 'tt1', name: 'Physician Visit' },
    assignedDriver: { _id: 'd1', name: 'Dave Driver' },
    date: '2026-07-05',
    time: '09:00',
    pickupLocation: 'Sunrise Care',
    dropoffLocation: 'Dr. Smith Office',
    returnNeeded: false,
    outsideAgency: false,
    status: 'scheduled',
    ...overrides,
  };
}

function makeOverview(overrides: Partial<DashboardOverview> = {}): DashboardOverview {
  return {
    pendingApprovals: 2,
    todayTransports: [makeTransport({ _id: 'today1' })],
    weekTransports: [makeTransport({ _id: 'week1', date: '2026-07-08' })],
    monthStats: { scheduled: 5, completed: 5, cancelled: 1 },
    ...overrides,
  };
}

describe('AdminDashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function renderDashboard() {
    return render(
      <MemoryRouter>
        <AdminDashboard />
      </MemoryRouter>,
    );
  }

  it('renders all four sections with the overview data', async () => {
    getDashboardOverviewMock.mockResolvedValue(makeOverview());
    renderDashboard();

    // Pending Approvals card shows the count.
    const pendingCard = await screen.findByLabelText('Pending Approvals');
    expect(within(pendingCard).getByText('2')).toBeInTheDocument();

    // Monthly stats.
    expect(screen.getByText('Completed (month)')).toBeInTheDocument();
    expect(screen.getByText('Cancelled (month)')).toBeInTheDocument();

    // Today's schedule + this week's upcoming sections render their trips.
    expect(screen.getByText("Today's Schedule")).toBeInTheDocument();
    expect(screen.getByText("This Week's Upcoming")).toBeInTheDocument();
    expect(screen.getAllByText('Alice Resident').length).toBeGreaterThan(0);
  });

  it('links the Pending Approvals card to the filtered transport list', async () => {
    getDashboardOverviewMock.mockResolvedValue(makeOverview());
    renderDashboard();

    const pendingCard = await screen.findByLabelText('Pending Approvals');
    expect(pendingCard).toHaveAttribute('href', '/transports?status=pending_approval');
  });

  it('shows an empty message when there are no trips today', async () => {
    getDashboardOverviewMock.mockResolvedValue(
      makeOverview({ todayTransports: [], weekTransports: [] }),
    );
    renderDashboard();

    expect(await screen.findByText('No transports scheduled for today.')).toBeInTheDocument();
    expect(screen.getByText('No upcoming transports this week.')).toBeInTheDocument();
  });

  it('surfaces a server error', async () => {
    getDashboardOverviewMock.mockRejectedValue(new Error('Access denied'));
    renderDashboard();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Access denied');
  });
});
