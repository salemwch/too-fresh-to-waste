import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { notificationEngineService } from '@/services/notification-engine.service';
import {
  deferred,
  ENGINE_LOCALES,
  engineMessages,
  engineStats,
  ok,
  renderEngine,
  settle,
  statCounts,
  statRates,
  statRow,
  type EngineTestLocale,
} from '@/test-support/notification-engine-fixtures';

import { EnginePerformanceTab } from '../engine-performance-tab';

jest.mock('@/services/notification-engine.service', () => ({
  notificationEngineService: { getStats: jest.fn() },
}));

const service = notificationEngineService as jest.Mocked<typeof notificationEngineService>;

const percent = (locale: EngineTestLocale, fraction: number) =>
  new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(fraction);
const count = (locale: EngineTestLocale, n: number) => new Intl.NumberFormat(locale).format(n);

/** The value shown on the KPI card whose label is `label`. */
const kpiValue = (label: string) =>
  screen
    .getByText(label, { selector: 'span' })
    .parentElement?.parentElement?.querySelector('.font-mono')?.textContent;

/** The body cells of the outcomes table, row by row. */
const tableRows = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(1)
    .map(tr =>
      within(tr)
        .getAllByRole('cell')
        .map(td => td.textContent),
    );

beforeEach(() => {
  jest.clearAllMocks();
});

describe.each(ENGINE_LOCALES)('EnginePerformanceTab (%s)', locale => {
  const perf = () => engineMessages(locale).performance;

  it('puts each rate on its own KPI', async () => {
    const rates = statRates({ open: 0.31, attributed: 0.12, purchase: 0.07, optOut: 0.02 });
    service.getStats.mockResolvedValue(
      ok(engineStats({ counts: statCounts(200), rates }, [statRow('2026-11-01', statCounts(200))])),
    );
    renderEngine(locale, <EnginePerformanceTab />);
    await screen.findByRole('table');
    expect(kpiValue(perf().kpi.sent)).toBe(count(locale, 200));
    expect(kpiValue(perf().kpi.opened)).toBe(percent(locale, 0.31));
    expect(kpiValue(perf().kpi.ordered)).toBe(percent(locale, 0.12));
    expect(kpiValue(perf().kpi.bought)).toBe(percent(locale, 0.07));
    expect(kpiValue(perf().kpi.optOut)).toBe(percent(locale, 0.02));
  });

  it('sums each table column from its two halves, newest day first', async () => {
    const day = (d: string, sent: number) =>
      statRow(
        d,
        statCounts(sent, {
          opened: 9,
          attributedAfterOpen: 2,
          attributedWithoutOpen: 3,
          purchasedAfterOpen: 6,
          purchasedWithoutOpen: 1,
          purchaseReversed: 4,
          optOutConsentRevoked: 1,
          optOutPushDisabled: 2,
        }),
      );
    service.getStats.mockResolvedValue(
      ok(
        engineStats({ counts: statCounts(66), rates: statRates() }, [
          day('2026-10-30', 11),
          day('2026-11-01', 33),
          day('2026-10-31', 22),
        ]),
      ),
    );
    renderEngine(locale, <EnginePerformanceTab />);
    await screen.findByRole('table');
    const rows = tableRows();
    expect(rows.map(cells => cells[3])).toEqual([33, 22, 11].map(n => count(locale, n)));
    // opened, ordered (2 + 3), bought (6 + 1), refunded, opted out (1 + 2)
    expect(rows[0]?.slice(4)).toEqual([9, 5, 7, 4, 3].map(n => count(locale, n)));
  });

  it('labels a reason it does not know as "other", never as the raw code', async () => {
    service.getStats.mockResolvedValue(
      ok(
        engineStats(
          { counts: statCounts(150, { skipped: { brand_new_reason: 4 } }), rates: statRates() },
          [statRow('2026-11-01', statCounts(150))],
        ),
      ),
    );
    renderEngine(locale, <EnginePerformanceTab />);
    expect(await screen.findByText(engineMessages(locale).reasons.other)).toBeInTheDocument();
    expect(screen.queryByText('brand_new_reason')).not.toBeInTheDocument();
  });

  it('shows skeletons and no number while the first range loads', async () => {
    service.getStats.mockReturnValue(new Promise(() => undefined) as never);
    const { container } = renderEngine(locale, <EnginePerformanceTab />);
    await settle();
    expect(container.querySelector('.animate-pulse')).not.toBeNull();
    expect(screen.queryByText(perf().kpi.sent, { selector: 'span' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText(perf().empty.title)).not.toBeInTheDocument();
  });

  it('explains the dashes when rows exist but nothing was sent', async () => {
    service.getStats.mockResolvedValue(
      ok(
        engineStats(
          { counts: statCounts(0, { skipped: { cap_reached: 5 } }), rates: statRates() },
          [statRow('2026-11-01', statCounts(0, { skipped: { cap_reached: 5 } }))],
        ),
      ),
    );
    renderEngine(locale, <EnginePerformanceTab />);
    expect(
      await screen.findByText(perf().notEnough.replace('{sent}', '0').replace('{min}', '100')),
    ).toBeInTheDocument();
  });

  it('keeps the numbers when a later refresh fails, and says so in place', async () => {
    service.getStats.mockResolvedValueOnce(
      ok(
        engineStats({ counts: statCounts(4321), rates: statRates() }, [
          statRow('2026-11-01', statCounts(4321)),
        ]),
      ),
    );
    const { client } = renderEngine(locale, <EnginePerformanceTab />);
    await screen.findByRole('table');
    service.getStats.mockRejectedValue(new Error('Network Error'));
    await act(() => client.refetchQueries().catch(() => undefined));

    expect(await screen.findByText(perf().refreshError.title)).toBeInTheDocument();
    expect(screen.queryByText(perf().loadError.title)).not.toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(kpiValue(perf().kpi.sent)).toBe(count(locale, 4321));
  });

  it('never shows the old range’s numbers under the new range’s dates', async () => {
    service.getStats.mockResolvedValueOnce(
      ok(
        engineStats({ counts: statCounts(4321), rates: statRates() }, [
          statRow('2026-11-01', statCounts(4321)),
        ]),
      ),
    );
    const next = deferred<never>();
    service.getStats.mockReturnValueOnce(next.promise);
    renderEngine(locale, <EnginePerformanceTab />);
    await waitFor(() => expect(kpiValue(perf().kpi.sent)).toBe(count(locale, 4321)));

    const seven = screen.getByRole('tab', { name: perf().range.replace('{days}', '7') });
    fireEvent.mouseDown(seven);
    fireEvent.click(seven);
    await waitFor(() => expect(service.getStats).toHaveBeenCalledTimes(2));
    await settle();
    expect(screen.queryByText(count(locale, 4321))).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

describe('EnginePerformanceTab across Tunis midnight', () => {
  afterEach(() => jest.useRealTimers());

  it('asks for the new Tunis day once the tab has stayed open past midnight', async () => {
    // 22:59:30 UTC is 23:59:30 in Tunis (UTC+1, no DST).
    jest.useFakeTimers({ now: new Date('2026-11-02T22:59:30Z'), advanceTimers: true });
    service.getStats.mockResolvedValue(
      ok(engineStats({ counts: statCounts(0), rates: statRates() }, [])),
    );
    renderEngine('en', <EnginePerformanceTab />);
    await waitFor(() => expect(service.getStats).toHaveBeenCalledTimes(1));
    expect(service.getStats.mock.calls[0]?.[1]).toBe('2026-11-02');

    // Nothing else happens on the page: the tab notices the new day by itself.
    act(() => jest.advanceTimersByTime(61_000));
    await waitFor(() => expect(service.getStats).toHaveBeenCalledTimes(2));
    expect(service.getStats.mock.calls[1]?.[1]).toBe('2026-11-03');
  });
});
