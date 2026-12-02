import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { adminService } from '@/services/admin.service';

import AdminAnalyticsPage from '../analytics/page';
import AdminOffersPage from '../offers/page';
import AdminSettingsPage from '../settings/page';

/**
 * The admin downloads (analytics CSV, offers CSV, system config JSON) used to
 * fail in silence: no catch, or a catch that dropped the error. A refused
 * download now says so: the server's reason and reference (read back from the
 * Blob by the API client, `blob-error-body.test.ts`), or the page's own line
 * when no answer came.
 */

const mockToastError = jest.fn();
jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), {
    error: (...args: unknown[]) => mockToastError(...args),
    success: jest.fn(),
    dismiss: jest.fn(),
  }),
}));
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
  usePathname: () => '/admin',
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));
jest.mock('@/services/admin.service', () => ({
  adminService: {
    exportAuditLogs: jest.fn(),
    exportOffers: jest.fn(),
    exportConfig: jest.fn(),
  },
}));

const config = {
  id: 'c1',
  version: '7',
  isActive: true,
  platformSettings: {
    maintenanceMode: false,
    allowNewRegistrations: true,
    requireEstablishmentApproval: true,
    maxOffersPerEstablishment: 10,
    defaultOfferExpirationHours: 24,
    minOrderValue: 1,
    maxOrderValue: 500,
    platformCommissionRate: 19,
    autoRefundTimeoutHours: 48,
  },
  notificationSettings: {
    emailEnabled: true,
    smsEnabled: false,
    pushNotificationsEnabled: true,
    adminEmailAlerts: true,
    orderConfirmationEnabled: true,
    orderReminderEnabled: true,
    promotionalEmailsEnabled: false,
  },
  securitySettings: {
    maxLoginAttempts: 5,
    loginAttemptWindow: 15,
    accountLockoutDuration: 30,
    passwordMinLength: 8,
    passwordRequireSpecialChar: true,
    passwordRequireNumbers: true,
    passwordRequireUppercase: true,
    sessionTimeout: 60,
    twoFactorAuthRequired: false,
  },
  paymentSettings: {
    stripeEnabled: false,
    paypalEnabled: false,
    minimumPayoutAmount: 50,
    payoutFrequency: 'weekly',
    automaticPayouts: false,
    refundProcessingDays: 5,
  },
  lastModifiedBy: 'a',
  createdBy: 'a',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const idle = { mutate: jest.fn(), isPending: false };
const autoFeature = jest.fn();
const updateExpired = jest.fn();
jest.mock('@/hooks/use-admin', () => ({
  usePlatformAnalytics: () => ({ data: undefined, isLoading: false, isRefetchError: false }),
  useSystemConfig: () => ({ data: config, isLoading: false }),
  useConfigHistory: () => ({ data: undefined }),
  useUpdateSystemConfig: () => idle,
  useRollbackConfig: () => idle,
  useImportConfig: () => idle,
  useValidateConfigImport: () => idle,
  useRestoreOffer: () => idle,
  useBulkOfferAction: () => idle,
  useOfferStats: () => ({ data: undefined, isLoading: false }),
  useAdminOffers: () => ({ data: { data: [], meta: { total: 0 } }, isLoading: false }),
  useLowPickupOffers: () => ({ data: undefined, isLoading: false }),
  usePriceViolations: () => ({ data: undefined, isLoading: false }),
  useDeletedOffers: () => ({ data: { data: [], total: 0 }, isLoading: false }),
  useOfferDetail: () => ({ data: undefined, isLoading: false }),
  useExpiringOffers: () => ({ data: undefined, isLoading: false }),
  useTriggerAutoFeaturing: () => ({ mutate: autoFeature, isPending: false }),
  useUpdateExpiredOffers: () => ({ mutate: updateExpired, isPending: false }),
  useReserveOfferQuantity: () => idle,
  useCancelOfferReservation: () => idle,
}));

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

const renderIn = (locale: Locale, page: React.ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        {page}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );

const refused = {
  response: {
    status: 413,
    data: { code: 'EXPORT_TOO_LARGE', message: 'Pick a shorter period.', errorId: 'ERR-31' },
  },
};

/** Each download: its page, how to find its button, the service call, the fallback line. */
const DOWNLOADS = [
  {
    name: 'analytics CSV',
    page: <AdminAnalyticsPage />,
    button: (l: Locale) => MESSAGES[l].adminAnalytics.export,
    call: () => jest.mocked(adminService.exportAuditLogs),
    fallback: (l: Locale) => MESSAGES[l].adminAnalytics.exportFailed,
  },
  {
    name: 'offers CSV',
    page: <AdminOffersPage />,
    button: (l: Locale) => MESSAGES[l].dashboard.adminOffers.actions.export,
    call: () => jest.mocked(adminService.exportOffers),
    fallback: (l: Locale) => MESSAGES[l].dashboard.adminOffers.actions.exportFailed,
  },
  {
    name: 'system config',
    page: <AdminSettingsPage />,
    // The settings header's own buttons are still English (noted, out of scope).
    button: () => 'Export',
    call: () => jest.mocked(adminService.exportConfig),
    fallback: (l: Locale) => MESSAGES[l].dashboard.admin.settings.exportFailed,
  },
] as const;

describe.each(DOWNLOADS)('a refused $name download', ({ page, button, call, fallback }) => {
  it("shows the server's reason and its reference", async () => {
    call().mockRejectedValue(refused as never);
    renderIn('en', page);

    fireEvent.click(screen.getByRole('button', { name: button('en') }));

    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(mockToastError).toHaveBeenCalledWith(
      'Pick a shorter period.',
      expect.objectContaining({ description: 'Reference: ERR-31' }),
    );
  });

  it.each(['fr', 'ar'] as const)('no answer: says the export failed (%s)', async locale => {
    call().mockRejectedValue(new Error('Network Error') as never);
    renderIn(locale, page);

    fireEvent.click(screen.getByRole('button', { name: button(locale) }));

    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(mockToastError).toHaveBeenCalledWith(fallback(locale), undefined);
  });
});

describe('the offers page bulk runs', () => {
  const failWith = (error: unknown) => (_vars: unknown, opts: { onError: (e: unknown) => void }) =>
    opts.onError(error);

  it("a refused auto-feature run shows the server's reason and reference", async () => {
    autoFeature.mockImplementation(failWith(refused));
    renderIn('en', <AdminOffersPage />);

    fireEvent.click(
      screen.getByRole('button', { name: en.dashboard.adminOffers.actions.autoFeature }),
    );

    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith('Pick a shorter period.', {
        description: 'Reference: ERR-31',
      }),
    );
  });

  it.each(['en', 'fr', 'ar'] as const)(
    'an expiry run with no answer says the offers were not updated (%s)',
    async locale => {
      updateExpired.mockImplementation(failWith(new Error('Network Error')));
      renderIn(locale, <AdminOffersPage />);
      const t = MESSAGES[locale].dashboard.adminOffers.actions;

      fireEvent.click(screen.getByRole('button', { name: t.updateExpired }));

      await waitFor(() =>
        expect(mockToastError).toHaveBeenCalledWith(t.updateExpiredFailed, undefined),
      );
    },
  );
});
