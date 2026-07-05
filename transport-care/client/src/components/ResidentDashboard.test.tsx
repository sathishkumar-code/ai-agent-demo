import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ResidentDashboard from './ResidentDashboard';
import type { DashboardTransport, ResidentDashboard as ResidentDashboardData } from '../lib/dashboard';

// The resident dashboard API is mocked so the component's fetch is observable
// without a live server.
const { getResidentDashboardMock } = vi.hoisted(() => ({
  getResidentDashboardMock: vi.fn(),
}));

vi.mock('../lib/dashboard', () => ({
  getResidentDashboard: getResidentDashboardMock,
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
    date: '2026-07-06',
    time: '09:00',
    pickupLocation: 'Sunrise Care',
    dropoffLocation: 'Dr. Smith Office',
    returnNeeded: false,
    outsideAgency: false,
    status: 'scheduled',
    ...overrides,
  };
}

function makeData(overrides: Partial<ResidentDashboardData> = {}): ResidentDashboardData {
  return {
    upcomingTransports: [makeTransport({ _id: 'up1', date: '2026-07-06' })],
    recentRequests: [
      makeTransport({ _id: 'rec1', date: '2026-07-06' }),
      makeTransport({ _id: 'rec2', date: '2026-07-01', status: 'completed' }),
    ],
    ...overrides,
  };
}

describe('ResidentDashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function renderDashboard() {
    return render(
      <MemoryRouter>
        <ResidentDashboard />
      </MemoryRouter>,
    );
  }

  it('renders the upcoming and recent sections with the resident data', async () => {
    getResidentDashboardMock.mockResolvedValue(makeData());
    renderDashboard();

    const upcoming = (await screen.findByText('Upcoming Transports')).closest('section');
    const recent = screen.getByText('Recent Requests').closest('section');
    expect(upcoming).not.toBeNull();
    expect(recent).not.toBeNull();

    // The upcoming section shows the scheduled trip's type.
    expect(within(upcoming as HTMLElement).getByText('Physician Visit')).toBeInTheDocument();
    // The recent section shows the completed request too.
    expect(within(recent as HTMLElement).getByText('Completed')).toBeInTheDocument();
  });

  it('renders a prominent New Transport Request button linking to the create form', async () => {
    getResidentDashboardMock.mockResolvedValue(makeData());
    renderDashboard();

    const button = await screen.findByRole('link', { name: 'New Transport Request' });
    expect(button).toHaveAttribute('href', '/transports');
  });

  it('shows empty messages when there are no trips', async () => {
    getResidentDashboardMock.mockResolvedValue(
      makeData({ upcomingTransports: [], recentRequests: [] }),
    );
    renderDashboard();

    expect(await screen.findByText('You have no upcoming transports.')).toBeInTheDocument();
    expect(screen.getByText('You have not made any requests yet.')).toBeInTheDocument();
  });

  it('surfaces a server error', async () => {
    getResidentDashboardMock.mockRejectedValue(new Error('Access denied'));
    renderDashboard();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Access denied');
  });
});
