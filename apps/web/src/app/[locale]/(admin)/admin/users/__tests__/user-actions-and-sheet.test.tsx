import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { UserRole, UserStatus } from '@foodwaste/shared';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import AdminUsersPage from '../page';

import type { AdminUser, UserActivityData } from '@/types/admin';

/**
 * The admin users page: a refused status change or deletion says so (the
 * server's reason and reference, or the page's own line when no answer came)
 * instead of leaving the dialog open in silence, and the detail sheet reads in
 * the page's language.
 */

const mockToastError = jest.fn();
jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), {
    error: (...args: unknown[]) => mockToastError(...args),
    success: jest.fn(),
    dismiss: jest.fn(),
  }),
}));

const user: AdminUser = {
  id: '66a1b2c3d4e5f6789012ab01',
  firstName: 'Amira',
  lastName: 'Trabelsi',
  email: 'amira@example.tn',
  role: UserRole.CONSUMER,
  status: UserStatus.ACTIVE,
  isEmailVerified: true,
  isPhoneVerified: false,
  createdAt: '2026-01-10T10:00:00.000Z',
  updatedAt: '2026-11-30T10:00:00.000Z',
  lastLoginAt: '2026-12-01T10:00:00.000Z',
};

const activity: UserActivityData = {
  userId: user.id,
  user: { firstName: 'Amira', lastName: 'Trabelsi', email: user.email, createdAt: user.createdAt },
  period: { startDate: '2026-11-01', endDate: '2026-12-01', days: 30 },
  summary: {
    totalActions: 4,
    statusChanges: 1,
    loginAttempts: 3,
    lastActivity: '2026-12-01T10:00:00.000Z',
    accountAge: 325,
    activityScore: 40,
  },
  metrics: { averageActionsPerDay: 0.13, activityTrend: 'increasing', riskScore: 10 },
  recentEvents: [
    {
      type: 'status_change',
      description: 'Status set to active',
      timestamp: '2026-12-01T10:00:00.000Z',
      severity: 'low',
    },
  ],
  auditTrail: [
    {
      id: 'a1',
      action: 'activate',
      description: 'Activated',
      timestamp: '2026-12-01T10:00:00.000Z',
      adminEmail: 'admin@example.tn',
      severity: 'low',
    },
  ],
  totalEvents: 5,
};

let detail: { data: AdminUser | undefined; isError: boolean; error: unknown };
const updateStatus = jest.fn();
const deleteUser = jest.fn();

jest.mock('@/hooks/use-admin', () => ({
  useUserSearch: () => ({
    data: { users: [user], total: 1, page: 1, limit: 20, totalPages: 1 },
    isLoading: false,
  }),
  useUserDetail: (id: string | null) => ({
    data: id ? detail.data : undefined,
    isLoading: false,
    isError: id ? detail.isError : false,
    error: detail.error,
    refetch: jest.fn(),
  }),
  useUserOverview: () => ({ data: undefined }),
  useUserActivity: (id: string | null) => ({ data: id ? activity : undefined, isLoading: false }),
  useUpdateUserStatus: () => ({ mutate: updateStatus, isPending: false }),
  useDeleteUser: () => ({ mutate: deleteUser, isPending: false }),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  detail = { data: user, isError: false, error: null };
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

const renderPage = (locale: Locale = 'en') =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <AdminUsersPage />
    </NextIntlClientProvider>,
  );

/** Opens the row's menu from the keyboard (Enter on the trigger) and picks `item`. */
const pickRowAction = (locale: Locale, item: string) => {
  const t = MESSAGES[locale].dashboard.admin.users;
  fireEvent.keyDown(screen.getByRole('button', { name: t.columns.actions }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
};

const confirmWithReason = (locale: Locale, confirmLabel: string) => {
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Fraud report' } });
  fireEvent.click(within(dialog).getByRole('button', { name: confirmLabel }));
  void locale;
};

const answered = {
  response: {
    data: { code: 'FORBIDDEN', message: 'You cannot suspend an admin.', errorId: 'ERR-9' },
  },
};

describe('a refused user action', () => {
  it("shows the server's reason and reference when a suspension is refused", async () => {
    updateStatus.mockImplementation((_vars, opts: { onError: (e: unknown) => void }) =>
      opts.onError(answered),
    );
    renderPage('en');
    const t = en.dashboard.admin.users;

    pickRowAction('en', t.actions.suspend);
    confirmWithReason('en', t.actions.suspend);

    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(mockToastError).toHaveBeenCalledWith(
      'You cannot suspend an admin.',
      expect.objectContaining({ description: 'Reference: ERR-9' }),
    );
    // Nothing changed, so the dialog stays for another try.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it.each(['en', 'fr', 'ar'] as const)(
    'says the deletion did not go through when no answer came (%s)',
    async locale => {
      deleteUser.mockImplementation((_vars, opts: { onError: (e: unknown) => void }) =>
        opts.onError(new Error('Network Error')),
      );
      renderPage(locale);
      const t = MESSAGES[locale].dashboard.admin.users;

      pickRowAction(locale, t.actions.delete);
      confirmWithReason(locale, t.actions.delete);

      await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
      expect(mockToastError).toHaveBeenCalledWith(
        t.deleteFailed,
        expect.objectContaining({ description: undefined }),
      );
    },
  );

  it('says the status change failed when no answer came', async () => {
    updateStatus.mockImplementation((_vars, opts: { onError: (e: unknown) => void }) =>
      opts.onError(new Error('timeout')),
    );
    renderPage('fr');
    const t = fr.dashboard.admin.users;

    pickRowAction('fr', t.actions.block);
    confirmWithReason('fr', t.actions.block);

    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(mockToastError).toHaveBeenCalledWith(t.actionFailed, expect.anything());
  });
});

describe('the user detail sheet', () => {
  it.each(['fr', 'ar'] as const)(
    'reads in the page language (%s), with no English left',
    locale => {
      renderPage(locale);
      const t = MESSAGES[locale].dashboard.admin.users;

      pickRowAction(locale, t.actions.view);

      const sheet = screen.getByRole('dialog');
      expect(within(sheet).getByRole('tab', { name: t.detail.tabs.overview })).toBeInTheDocument();
      expect(within(sheet).getByText(t.detail.identity)).toBeInTheDocument();
      expect(within(sheet).getByText(t.detail.memberSince)).toBeInTheDocument();
      for (const english of [
        'Identity',
        'Member since',
        'Never logged in',
        'Verified',
        'Overview',
      ]) {
        expect(within(sheet).queryByText(english)).toBeNull();
      }
    },
  );

  it('shows a failed load in the page language, with the reference and Retry', () => {
    detail = {
      data: undefined,
      isError: true,
      error: { response: { data: { errorId: 'ERR-3' } } },
    };
    renderPage('ar');
    const t = ar.dashboard.admin.users;

    pickRowAction('ar', t.actions.view);

    const sheet = screen.getByRole('dialog');
    expect(within(sheet).getByText(t.detail.loadFailed)).toBeInTheDocument();
    expect(within(sheet).getByText(t.detail.loadFailedBody)).toBeInTheDocument();
    expect(
      within(sheet).getByText(ar.common.errorReference.replace('{id}', 'ERR-3')),
    ).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: ar.common.retry })).toBeInTheDocument();
  });
});

describe('the most active day', () => {
  afterEach(() => {
    delete activity.metrics.mostActiveDay;
  });

  const openActivity = (locale: Locale) => {
    const t = MESSAGES[locale].dashboard.admin.users;
    pickRowAction(locale, t.actions.view);
    fireEvent.mouseDown(screen.getByRole('tab', { name: t.detail.tabs.activity }));
    return screen.getByRole('dialog');
  };

  it.each(['en', 'fr', 'ar'] as const)('is a date in the page language (%s)', locale => {
    activity.metrics.mostActiveDay = '2026-03-02';
    renderPage(locale);

    const sheet = openActivity(locale);
    const expected = new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(new Date(Date.UTC(2026, 2, 2, 12)));

    expect(
      within(sheet).getByText(MESSAGES[locale].dashboard.admin.users.detail.mostActiveDay),
    ).toBeInTheDocument();
    expect(within(sheet).getByText(expected)).toBeInTheDocument();
    expect(within(sheet).queryByText('2026-03-02')).toBeNull();
  });

  it.each(['Mon Mar 02 2026', '2026-02-30', '2026-13-02', '2026-3-2', 'not a date'])(
    'a label it cannot read (%s) leaves the row out rather than show it in English',
    label => {
      activity.metrics.mostActiveDay = label;
      renderPage('fr');

      const sheet = openActivity('fr');

      expect(within(sheet).queryByText(fr.dashboard.admin.users.detail.mostActiveDay)).toBeNull();
      expect(within(sheet).queryByText(label)).toBeNull();
    },
  );
});
