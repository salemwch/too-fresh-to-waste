import { act, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../messages/en.json';
import { formatMoney } from '@/lib/format';
import { AdminTrendChart, type TrendPoint } from '../admin-trend-chart';

/**
 * The card (title, delta, loading and empty states) renders at once; the
 * Recharts plot is a `next/dynamic` chunk (`admin-trend-chart-plot.tsx`), so
 * every read of it, and every "no plot" assertion, first lets that import
 * settle inside `act` (`settlePlot`) and then reads synchronously. A `findBy`
 * wait runs outside `act`, where React 19 holds a Suspense retry back up to
 * 300 ms (FALLBACK_THROTTLE_MS) on a real timer, which full-suite load can
 * push past `findBy`'s one second. `next/dynamic` is the App Router loader here, as Next
 * aliases it for `app/` code; Jest alone would resolve the Pages Router one.
 *
 * `ResponsiveContainer` never measures a size under jsdom and so never renders
 * its children; recharts is replaced by plain elements that expose what the
 * plot is handed, which is the seam this split created.
 */
jest.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  // An <svg>, as recharts draws: the plot's <defs> gradient is SVG-only markup.
  AreaChart: ({ data, children }: { data: unknown; children: React.ReactNode }) => (
    <svg data-testid='area-chart' data-points={JSON.stringify(data)}>
      {children}
    </svg>
  ),
  Area: ({ dataKey }: { dataKey: string }) => <div data-testid='area' data-datakey={dataKey} />,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  // Runs the plot's own value formatter, so the series and title the card hands
  // across the dynamic-import seam are what the tooltip actually shows.
  Tooltip: ({ formatter }: { formatter: (value: number) => [string, string] }) => {
    const [value, name] = formatter(1234.5);
    return <div data-testid='tooltip' data-value={value} data-name={name} />;
  },
}));

jest.mock('next/dynamic', () => jest.requireActual('next/dist/shared/lib/app-dynamic'));

/** Lets the dynamic plot import resolve and React commit whatever it renders. */
const settlePlot = () =>
  act(async () => {
    await import('../admin-trend-chart-plot');
    await new Promise(resolve => setTimeout(resolve, 0));
  });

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
  it('has the plot mounted once settlePlot returns, so the "no plot" checks below can fail', async () => {
    renderChart([point('2026-10-01', 1, 10)]);
    await settlePlot();

    expect(screen.getByTestId('area-chart')).toBeInTheDocument();
  });

  it('shows a skeleton and nothing else while the analytics load', async () => {
    renderChart([point('2026-10-01', 1, 10)], { isLoading: true });
    await settlePlot();

    expect(screen.queryByText('Revenue')).toBeNull();
    expect(screen.queryByTestId('area-chart')).toBeNull();
  });

  it('shows the empty label, not a plot, for a period with no points', async () => {
    renderChart([]);
    await settlePlot();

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
    await settlePlot();

    const plotted = JSON.parse(screen.getByTestId('area-chart').getAttribute('data-points')!);
    expect(plotted.map((p: TrendPoint) => p.date)).toEqual([
      '2026-10-01',
      '2026-10-02',
      '2026-10-03',
    ]);
  });

  it.each(['revenue', 'orders'] as const)('plots the %s series it was asked for', async series => {
    renderChart([point('2026-10-01', 1, 10), point('2026-10-02', 2, 20)], { series });
    await settlePlot();

    expect(screen.getByTestId('area').getAttribute('data-datakey')).toBe(series);
  });

  it.each([
    ['revenue', formatMoney('en', 1234.5)],
    ['orders', new Intl.NumberFormat('en').format(1234.5)],
  ] as const)(
    'labels the %s tooltip with the card title and formats the value for that series',
    async (series, expected) => {
      renderChart([point('2026-10-01', 1, 10), point('2026-10-02', 2, 20)], { series });
      await settlePlot();

      const tooltip = screen.getByTestId('tooltip');
      expect(tooltip.getAttribute('data-name')).toBe('Revenue');
      expect(tooltip.getAttribute('data-value')).toBe(expected);
    },
  );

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
