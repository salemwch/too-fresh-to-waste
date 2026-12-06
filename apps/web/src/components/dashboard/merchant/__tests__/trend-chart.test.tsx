import { act, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../messages/en.json';
import { TrendChart } from '../trend-chart';
import type { MerchantSalesChart } from '@/types/payments';

/**
 * The plot is a `next/dynamic` chunk (`trend-chart-plot.tsx`), so it renders
 * after the card. Every render below lets that import settle inside `act`
 * (`renderChart` awaits `settlePlot`) and then reads synchronously: inside
 * `act` React commits the resolved chunk at once, while a `findBy` wait runs
 * outside `act`, where React 19 holds a Suspense retry back up to 300 ms
 * (FALLBACK_THROTTLE_MS) on a real timer. That hold ate a third of `findBy`'s
 * one-second budget, and under full-suite load the rest ran out. A "no plot"
 * assertion after the settle cannot pass against a plot that mounts later.
 *
 * `next/dynamic` is the App Router loader here, as Next aliases it for `app/`
 * code; Jest alone would resolve the Pages Router one.
 *
 * `ResponsiveContainer` never measures a real size under jsdom, so it never
 * renders its children at all - the real recharts components are untestable
 * here by construction, not by an oversight. Mocking the library to plain
 * elements that expose the props TrendChart actually passes down (which
 * `dataKey` feeds the plotted line, and what `chartData` holds) is what makes
 * "earned, not bags, is what's plotted" and "the X label is Africa/Tunis"
 * checkable at all.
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
  XAxis: ({ dataKey }: { dataKey: string }) => <div data-testid='x-axis' data-datakey={dataKey} />,
  YAxis: () => null,
  Tooltip: () => null,
  // Exposes where the peak marker is drawn, so the peak TrendChart computes is
  // checked on the far side of the dynamic-import seam.
  ReferenceDot: ({ x, y }: { x: string; y: number }) => (
    <div data-testid='peak-dot' data-x={x} data-y={String(y)} />
  ),
}));

jest.mock('next/dynamic', () => jest.requireActual('next/dist/shared/lib/app-dynamic'));

/** Lets the dynamic plot import resolve and React commit whatever it renders. */
const settlePlot = () =>
  act(async () => {
    await import('../trend-chart-plot');
    await new Promise(resolve => setTimeout(resolve, 0));
  });

type Slot = MerchantSalesChart['slots'][number];

/** Renders the card and lets its plot chunk settle inside `act`. */
async function renderChart(
  slots: Slot[],
  granularity: MerchantSalesChart['granularity'] = 'day',
  locale = 'en',
) {
  const view = render(
    <NextIntlClientProvider locale={locale} messages={en}>
      <TrendChart slots={slots} granularity={granularity} locale={locale} />
    </NextIntlClientProvider>,
  );
  await settlePlot();
  return view;
}

const plottedPoints = () =>
  JSON.parse(screen.getByTestId('area-chart').getAttribute('data-points')!);

describe('TrendChart', () => {
  // First, so it runs against the cold chunk: the only render in this file
  // that suspends (the lazy plot stays resolved for the tests after it).
  it('has the plot mounted once the render settles, so the "no plot" checks below can fail', async () => {
    await renderChart([{ start: '2026-09-01T10:00:00.000Z', orders: 1, bags: 1, earned: 5 }]);

    expect(screen.getByTestId('area-chart')).toBeInTheDocument();
  });

  it('plots the earnings figure, not the bag count, as the value each slot contributes to the line', async () => {
    await renderChart([{ start: '2026-09-01T10:00:00.000Z', orders: 2, bags: 3, earned: 12.5 }]);

    expect(screen.getByTestId('area').getAttribute('data-datakey')).toBe('earned');
    const points = plottedPoints();
    expect(points).toHaveLength(1);
    expect(points[0].earned).toBe(12.5);
    expect(points[0].earned).not.toBe(3);
  });

  it("labels an hourly slot in the merchant's own timezone (Africa/Tunis), not the browser's UTC", async () => {
    // 2026-09-25T23:00:00Z is 2026-09-26T00:00:00 in Africa/Tunis (UTC+1, no DST).
    await renderChart(
      [{ start: '2026-09-25T23:00:00.000Z', orders: 1, bags: 1, earned: 5 }],
      'hour',
      'en',
    );

    const points = plottedPoints();
    expect(points[0].label).toBe('00');
  });

  it('shows the empty-period message rather than an empty chart when there are no slots', async () => {
    await renderChart([]);

    expect(screen.getByText('No data available')).toBeInTheDocument();
    expect(screen.queryByTestId('area-chart')).toBeNull();
  });

  it('shows the empty-period message when every slot is zero, not a flat-zero chart', async () => {
    await renderChart([
      { start: '2026-09-01T10:00:00.000Z', orders: 0, bags: 0, earned: 0 },
      { start: '2026-09-02T10:00:00.000Z', orders: 0, bags: 0, earned: 0 },
    ]);

    expect(screen.getByText('No data available')).toBeInTheDocument();
    expect(screen.queryByTestId('area-chart')).toBeNull();
  });

  it('renders the chart (not the empty state) when at least one slot has activity', async () => {
    await renderChart([
      { start: '2026-09-01T10:00:00.000Z', orders: 0, bags: 0, earned: 0 },
      { start: '2026-09-02T10:00:00.000Z', orders: 1, bags: 1, earned: 5 },
    ]);

    expect(screen.queryByText('No data available')).toBeNull();
    expect(screen.getByTestId('area-chart')).toBeInTheDocument();
  });

  it('marks the highest-earning slot as the peak, wherever it sits in the period', async () => {
    await renderChart([
      { start: '2026-09-01T10:00:00.000Z', orders: 1, bags: 1, earned: 4 },
      { start: '2026-09-02T10:00:00.000Z', orders: 3, bags: 3, earned: 9 },
      { start: '2026-09-03T10:00:00.000Z', orders: 2, bags: 2, earned: 6 },
    ]);

    const dot = screen.getByTestId('peak-dot');
    const points: Array<{ label: string; earned: number }> = plottedPoints();
    expect(dot.getAttribute('data-x')).toBe(points[1]!.label);
    expect(dot.getAttribute('data-y')).toBe('9');
  });

  it('reverses the slot order for Arabic (RTL), not for English', async () => {
    const slots: Slot[] = [
      { start: '2026-09-01T10:00:00.000Z', orders: 1, bags: 1, earned: 1 },
      { start: '2026-09-02T10:00:00.000Z', orders: 1, bags: 1, earned: 2 },
      { start: '2026-09-03T10:00:00.000Z', orders: 1, bags: 1, earned: 3 },
    ];

    const { unmount } = await renderChart(slots, 'day', 'en');
    const enPoints = plottedPoints();
    expect(enPoints.map((p: { earned: number }) => p.earned)).toEqual([1, 2, 3]);
    unmount();

    await renderChart(slots, 'day', 'ar');
    const arPoints = plottedPoints();
    expect(arPoints.map((p: { earned: number }) => p.earned)).toEqual([3, 2, 1]);
  });
});
