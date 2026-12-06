import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { AdminAlertBand, ALERT_ICONS } from '@/components/dashboard/admin/admin-alert-band';
import { apiClient } from '@/lib/api-client';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import AdminDashboardPage from '../page';

/**
 * The dashboard's "health unknown" alert: the health request itself failed.
 * It now carries the failure's reason and its reference ("Reference:
 * ERR-..."), so an admin who reports it hands a developer the log line; with
 * no answer it keeps the page's own line and shows no reference.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn() },
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;
const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

/** Every request fails; the health one with `healthFailure`. */
function serveHealthFailure(healthFailure: unknown) {
  mockGet.mockImplementation(async url => {
    if (String(url).endsWith('/health')) throw healthFailure;
    throw new Error(`unmocked ${String(url)}`);
  });
}

function renderPage(locale: Locale) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <AdminDashboardPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

async function healthAlert(locale: Locale): Promise<HTMLElement> {
  const title = await screen.findByText(MESSAGES[locale].adminDashboard.alerts.healthUnknownTitle);
  const alert = title.closest('[role="alert"]');
  if (!(alert instanceof HTMLElement)) throw new Error('no alert around the health title');
  return alert;
}

describe('the health-unknown alert', () => {
  it("shows the server's reason and its reference", async () => {
    serveHealthFailure({
      response: {
        status: 502,
        data: { code: 'BAD_GATEWAY', message: 'The API is restarting.', errorId: 'ERR-81' },
      },
    });
    renderPage('en');

    const alert = await healthAlert('en');

    expect(within(alert).getByText('The API is restarting.')).toBeInTheDocument();
    expect(within(alert).getByText('Reference: ERR-81')).toBeInTheDocument();
  });

  it.each(['fr', 'ar'] as const)(
    'no answer: the page line, and no reference (%s)',
    async locale => {
      serveHealthFailure(new Error('Network Error'));
      renderPage(locale);

      const alert = await healthAlert(locale);

      expect(
        within(alert).getByText(MESSAGES[locale].adminDashboard.alerts.healthUnknownDetail),
      ).toBeInTheDocument();
      expect(within(alert).queryByText(/ERR-/u)).toBeNull();
    },
  );
});

describe('AdminAlertBand', () => {
  const band = (
    alerts: React.ComponentProps<typeof AdminAlertBand>['alerts'],
    locale: Locale = 'en',
  ) =>
    render(
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <AdminAlertBand alerts={alerts} />
      </NextIntlClientProvider>,
    );
  const base = {
    id: 'a',
    severity: 'critical' as const,
    icon: ALERT_ICONS.health,
    title: 'Title',
    detail: 'Detail',
    href: '/admin/health',
    actionLabel: 'Open',
  };

  it('shows the reference under the detail when one is given', () => {
    band([{ ...base, reference: 'Reference: ERR-1' }]);

    expect(screen.getByText('Reference: ERR-1')).toBeInTheDocument();
  });

  it.each([null, undefined])('shows no reference line for %p', reference => {
    const alert = reference === undefined ? base : { ...base, reference };
    const { container } = band([alert]);

    expect(container.querySelectorAll('p')).toHaveLength(2);
  });

  it.each(['en', 'fr', 'ar'] as const)('%s: names the region in the page language', locale => {
    band([base], locale);

    expect(
      screen.getByRole('region', { name: MESSAGES[locale].adminDashboard.alerts.regionLabel }),
    ).toBeInTheDocument();
  });

  it.each(['fr', 'ar'] as const)(
    "%s: the action link keeps the page's language instead of dropping to English",
    locale => {
      band([base], locale);

      expect(screen.getByRole('link', { name: /Open/u })).toHaveAttribute(
        'href',
        `/${locale}/admin/health`,
      );
    },
  );
});
