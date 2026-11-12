import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';
import { adminService } from '@/services/admin.service';

import DriverReportsPage from '../page';

import type { DriverReportListItem } from '@/types/admin';

/**
 * The admin list of driver reports: the filters reach the API as query
 * params, each row says who, where, why and how far from the pin, and the
 * page has its loading, empty and error states. Driven through the real
 * hooks; only the HTTP service is replaced.
 */

jest.mock('@/services/admin.service', () => ({
  adminService: { getDriverReports: jest.fn(), getDriverReport: jest.fn() },
}));

const getReports = adminService.getDriverReports as jest.MockedFunction<
  typeof adminService.getDriverReports
>;

const r = en.adminDrivers.reports;

const ROW: DriverReportListItem = {
  id: '66a1b2c3d4e5f6789012ab01',
  orderId: '66a1b2c3d4e5f6789012cd01',
  orderNumber: 'ORD-1042',
  driverId: '66a1b2c3d4e5f6789012ef01',
  driverName: 'Sami Ben Ali',
  storeName: 'Boulangerie Lac',
  kind: 'REPORT',
  reason: 'CUSTOMER_UNREACHABLE',
  distanceToCustomerMeters: 1240,
  orderStatusAtReport: 'out_for_delivery',
  reviewStatus: 'OPEN',
  createdAt: '2026-11-11T09:00:00.000Z',
};

function answer(rows: DriverReportListItem[]) {
  return {
    data: {
      status: 200,
      data: rows,
      meta: { page: 1, limit: 20, total: rows.length, totalPages: 1 },
      timestamp: '2026-11-11T09:00:00.000Z',
    },
  } as unknown as Awaited<ReturnType<typeof adminService.getDriverReports>>;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale='en' messages={en}>
        <DriverReportsPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('DriverReportsPage', () => {
  it('opens on the open reports, first page', async () => {
    getReports.mockResolvedValue(answer([ROW]));
    renderPage();

    await screen.findByText('ORD-1042');
    expect(getReports).toHaveBeenCalledWith({ page: 1, limit: 20, reviewStatus: 'OPEN' });
  });

  it('shows each row: order linked to its detail, driver, store, reason, kind, distance', async () => {
    getReports.mockResolvedValue(answer([ROW]));
    renderPage();

    const link = await screen.findByRole('link', { name: 'ORD-1042' });
    expect(link.getAttribute('href')).toBe(`/en/admin/drivers/reports/view?id=${ROW.id}`);
    expect(screen.getByText('Sami Ben Ali')).toBeTruthy();
    expect(screen.getByText('Boulangerie Lac')).toBeTruthy();
    expect(screen.getByText(r.reason.CUSTOMER_UNREACHABLE)).toBeTruthy();
    expect(screen.getAllByText(r.kind.REPORT).length).toBeGreaterThan(0);
    expect(screen.getByText('1.2 km')).toBeTruthy();
  });

  it('a failure with no pin and unknown names says so instead of printing null', async () => {
    getReports.mockResolvedValue(
      answer([
        {
          ...ROW,
          kind: 'FAILURE',
          reason: 'CUSTOMER_REFUSED',
          orderNumber: null,
          driverName: null,
          storeName: null,
          distanceToCustomerMeters: null,
          reviewStatus: 'REVIEWED',
        },
      ]),
    );
    renderPage();

    await screen.findByText(r.reason.CUSTOMER_REFUSED);
    expect(screen.getAllByText(r.unknown)).toHaveLength(3);
    expect(screen.getByText(r.noDistance)).toBeTruthy();
    const row = screen.getByText(r.reason.CUSTOMER_REFUSED).closest('tr') as HTMLElement;
    expect(within(row).getByText(r.kind.FAILURE)).toBeTruthy();
    expect(within(row).getByText(r.reviewStatus.REVIEWED)).toBeTruthy();
  });

  it('the status and type filters reach the API, and go back to page one', async () => {
    const twoPages = answer([ROW]);
    twoPages.data.meta = {
      page: 1,
      limit: 20,
      total: 40,
      totalPages: 2,
      hasNext: true,
      hasPrev: false,
    };
    getReports.mockResolvedValue(twoPages);
    renderPage();
    await screen.findByText('ORD-1042');

    fireEvent.click(screen.getByRole('button', { name: en.common.table.nextPage }));
    await waitFor(() =>
      expect(getReports).toHaveBeenLastCalledWith({ page: 2, limit: 20, reviewStatus: 'OPEN' }),
    );

    const status = screen.getByRole('group', { name: r.filter.status });
    const kind = screen.getByRole('group', { name: r.filter.kind });

    fireEvent.click(within(status).getByRole('button', { name: r.reviewStatus.REVIEWED }));
    await waitFor(() =>
      expect(getReports).toHaveBeenLastCalledWith({ page: 1, limit: 20, reviewStatus: 'REVIEWED' }),
    );

    fireEvent.click(within(kind).getByRole('button', { name: r.kind.FAILURE }));
    await waitFor(() =>
      expect(getReports).toHaveBeenLastCalledWith({
        page: 1,
        limit: 20,
        reviewStatus: 'REVIEWED',
        kind: 'FAILURE',
      }),
    );

    fireEvent.click(within(status).getByRole('button', { name: r.filter.all }));
    await waitFor(() =>
      expect(getReports).toHaveBeenLastCalledWith({ page: 1, limit: 20, kind: 'FAILURE' }),
    );
    expect(
      within(status).getByRole('button', { name: r.filter.all }).getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it.each([
    ['status', () => r.filter.status, () => r.reviewStatus.REVIEWED],
    ['type', () => r.filter.kind, () => r.kind.FAILURE],
  ])(
    'switching the %s filter never leaves the previous rows looking current while the new list loads',
    async (_name, group, option) => {
      getReports.mockResolvedValueOnce(answer([ROW]));
      let settle: (value: ReturnType<typeof answer>) => void = () => undefined;
      getReports.mockReturnValueOnce(
        new Promise(resolve => {
          settle = resolve;
        }),
      );
      const { container } = renderPage();
      await screen.findByText('ORD-1042');

      fireEvent.click(
        within(screen.getByRole('group', { name: group() })).getByRole('button', {
          name: option(),
        }),
      );

      await waitFor(() => expect(getReports).toHaveBeenCalledTimes(2));
      expect(screen.queryByText('ORD-1042')).toBeNull();
      expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);

      settle(answer([{ ...ROW, id: '66a1b2c3d4e5f6789012ab09', orderNumber: 'ORD-2077' }]));
      expect(await screen.findByText('ORD-2077')).toBeTruthy();
      expect(container.querySelectorAll('.animate-pulse')).toHaveLength(0);
    },
  );

  it('shows the table skeleton while the first page loads', () => {
    getReports.mockReturnValue(new Promise(() => {}));
    const { container } = renderPage();

    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
    expect(screen.queryByText(r.emptyTitle)).toBeNull();
  });

  it('shows the empty state when nothing matches', async () => {
    getReports.mockResolvedValue(answer([]));
    renderPage();

    expect(await screen.findByText(r.emptyTitle)).toBeTruthy();
    expect(screen.getByText(r.emptyBody)).toBeTruthy();
  });

  it('shows a translated error with a retry that asks again', async () => {
    getReports.mockRejectedValueOnce(new Error('Network Error'));
    renderPage();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(r.errorTitle)).toBeTruthy();
    expect(screen.queryByText('Network Error')).toBeNull();

    getReports.mockResolvedValue(answer([ROW]));
    fireEvent.click(within(alert).getByRole('button', { name: r.retry }));
    expect(await screen.findByText('ORD-1042')).toBeTruthy();
    expect(getReports).toHaveBeenCalledTimes(2);
  });
});
