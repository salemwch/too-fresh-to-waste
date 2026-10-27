import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../messages/en.json';
import { AdminTrendChart, type TrendPoint } from '../admin-trend-chart';

/**
 * The card (title, delta, loading and empty states) renders at once; the
 * Recharts plot is a `next/dynamic` chunk (`admin-trend-chart-plot.tsx`), so
 * every read of it waits with `findBy`.
 *
 * `ResponsiveContainer` never measures a size under jsdom and so never renders
 * its children; recharts is replaced by plain elements that expose what the
 * plot is handed, which is the seam this split created.
 */
jest.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AreaChart: ({ data, children }: { data: unknown; children: React.ReactNode }) => (
    <div data-testid='area-chart' data-points={JSON.stringify(data)}>
      {children}
    </div>
  ),
  Area: ({ dataKey }: { dataKey: string }) => <div data-testid='area' data-datakey={dataKey} />,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
}));

const point = (date: string, orders: number, revenue: number): TrendPoint => ({
  date,
  orders,
  revenue,
});

const renderChart = (
  data: TrendPoint[],
  {
    series = 'revenue',
    isLoading = false,
  }: { series?: 'revenue' | 'orders'; isLoading?: boolean } = {},
) =>
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      <AdminTrendChart
        data={data}
        series={series}
        title='Revenue'
        isLoading={isLoading}
        emptyLabel='Nothing in this period'
      />
    </NextIntlClientProvider>,
  );

describe('AdminTrendChart', () => {
  it('shows a skeleton and nothing else while the analytics load', () => {
    renderChart([point('2026-10-01', 1, 10)], { isLoading: true });

    expect(screen.queryByText('Revenue')).toBeNull();
    expect(screen.queryByTestId('area-chart')).toBeNull();
  });

  it('shows the empty label, not a plot, for a period with no points', () => {
    renderChart([]);

    expect(screen.getByText('Revenue')).toBeInTheDocument();
    expect(screen.getByText('Nothing in this period')).toBeInTheDocument();
    expect(screen.queryByTestId('area-chart')).toBeNull();
  });

  it('hands the plot the points in date order, whatever order the API sent', async () => {
    renderChart([
      point('2026-10-03', 3, 30),
      point('2026-10-01', 1, 10),
      point('2026-10-02', 2, 20),
    ]);

    const plotted = JSON.parse(
      (await screen.findByTestId('area-chart')).getAttribute('data-points')!,
    );
    expect(plotted.map((p: TrendPoint) => p.date)).toEqual([
      '2026-10-01',
      '2026-10-02',
      '2026-10-03',
    ]);
  });

  it.each(['revenue', 'orders'] as const)('plots the %s series it was asked for', async series => {
    renderChart([point('2026-10-01', 1, 10), point('2026-10-02', 2, 20)], { series });

    expect((await screen.findByTestId('area')).getAttribute('data-datakey')).toBe(series);
  });

  it('shows the change from the first point to the last, rising or falling', () => {
    const { unmount } = renderChart([point('2026-10-02', 0, 150), point('2026-10-01', 0, 100)]);
    expect(screen.getByText('+50.0%')).toBeInTheDocument();
    unmount();

    renderChart([point('2026-10-01', 0, 100), point('2026-10-02', 0, 75)]);
    expect(screen.getByText('-25.0%')).toBeInTheDocument();
  });

  it.each([
    ['one point cannot describe a trend', [point('2026-10-01', 1, 100)]],
    [
      'a first value of zero has no percentage',
      [point('2026-10-01', 0, 0), point('2026-10-02', 0, 50)],
    ],
  ])('shows no change when %s', (_case, data) => {
    renderChart(data);

    expect(screen.queryByText(/%$/)).toBeNull();
  });
});
