import { act, fireEvent, render, screen } from '@testing-library/react';
import * as Sentry from '@sentry/nextjs';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../messages/en.json';
import fr from '../../../messages/fr.json';
import ar from '../../../messages/ar.json';
import { ChartLoadBoundary } from '../chart-load-boundary';
import { TrendChart } from '../merchant/trend-chart';
import { AdminTrendChart } from '../admin/admin-trend-chart';

jest.mock('@sentry/nextjs', () => ({ captureException: jest.fn() }));

/*
 * Next's compiler aliases `next/dynamic` to the App Router loader
 * (`React.lazy` + Suspense) for everything under `app/`, and that loader
 * throws a failed import into the nearest error boundary. Jest resolves the
 * bare specifier to the Pages Router loader instead, which swallows the error
 * and shows `loading` forever, so without this the test would not see what
 * production does.
 */
jest.mock('next/dynamic', () => jest.requireActual('next/dist/shared/lib/app-dynamic'));

/*
 * Both plot chunks fail to load. `import()` compiles to a `require` under Jest,
 * so a throwing factory makes each chart's `next/dynamic` import reject, which
 * is exactly what an offline browser or a chunk deleted by a deploy produces.
 */
const CHUNK_ERROR = 'Loading chunk 4711 failed.';
jest.mock('../merchant/trend-chart-plot', () => {
  throw new Error('Loading chunk 4711 failed.');
});
jest.mock('../admin/admin-trend-chart-plot', () => {
  throw new Error('Loading chunk 4711 failed.');
});

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const captureException = Sentry.captureException as jest.Mock;
const reload = jest.fn();
const originalLocation = window.location;

beforeEach(() => {
  captureException.mockClear();
  reload.mockClear();
  // jsdom cannot reload; the boundary's Retry is a hard reload by design.
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, reload },
  });
  // React logs every error a boundary catches; the failure here is the point.
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  jest.restoreAllMocks();
});

/** Lets the rejected chunk import settle and React commit the boundary's fallback. */
const settle = () =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });

describe('ChartLoadBoundary', () => {
  it('renders its plot untouched when nothing fails', () => {
    render(
      <ChartLoadBoundary message='failed' retryLabel='Retry'>
        <div data-testid='plot' />
      </ChartLoadBoundary>,
    );

    expect(screen.getByTestId('plot')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(captureException).not.toHaveBeenCalled();
  });

  it('reports the error once and offers a reload when its plot throws', () => {
    const boom = new Error(CHUNK_ERROR);
    const Thrower = () => {
      throw boom;
    };
    render(
      <ChartLoadBoundary message='The chart could not load.' retryLabel='Retry'>
        <Thrower />
      </ChartLoadBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('The chart could not load.');
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(boom);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe.each(Object.keys(MESSAGES) as Locale[])(
  'a chart whose plot chunk fails to load (%s)',
  locale => {
    const messages = MESSAGES[locale];
    const failed = messages.dashboard.chartLoadFailed;
    const retry = messages.common.retry;

    it('merchant: keeps the card and its title, and shows the translated failure with Retry', async () => {
      render(
        <NextIntlClientProvider locale={locale} messages={messages}>
          <TrendChart
            slots={[{ start: '2026-09-01T10:00:00.000Z', orders: 1, bags: 1, earned: 5 }]}
            granularity='day'
            locale={locale}
          />
        </NextIntlClientProvider>,
      );
      await settle();

      expect(screen.getByText(messages.dashboard.trendChart.title)).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(failed);
      expect(captureException).toHaveBeenCalledTimes(1);
      expect((captureException.mock.calls[0]![0] as Error).message).toBe(CHUNK_ERROR);

      fireEvent.click(screen.getByRole('button', { name: retry }));
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('admin: keeps the card and its title, and shows the translated failure with Retry', async () => {
      render(
        <NextIntlClientProvider locale={locale} messages={messages}>
          <AdminTrendChart
            data={[{ date: '2026-10-01', orders: 1, revenue: 10 }]}
            series='revenue'
            title='Revenue'
            emptyLabel='Nothing in this period'
          />
        </NextIntlClientProvider>,
      );
      await settle();

      expect(screen.getByText('Revenue')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(failed);
      expect(captureException).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole('button', { name: retry }));
      expect(reload).toHaveBeenCalledTimes(1);
    });
  },
);
