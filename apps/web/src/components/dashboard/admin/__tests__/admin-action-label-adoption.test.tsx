import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import AdminAuditLogPage from '@/app/[locale]/(admin)/admin/audit-log/page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { ActivityFeed } from '../activity-feed';

import type { AuditLogItem } from '@/types/admin';

/**
 * The two places an administrator reads audit actions, the dashboard feed and
 * the audit log, show each one as its translated label. `admin-action-label`
 * proves the labels exist; this proves the pages use them, so a page that
 * went back to printing `establishment_publishing_stop_lifted` fails here.
 */

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
  usePathname: () => '/admin/audit-log',
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));
jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), delete: jest.fn(), patch: jest.fn() },
}));

const ACTION = 'establishment_publishing_stop_lifted';

const entry: AuditLogItem = {
  id: '66a1b2c3d4e5f6789012ab01',
  adminId: '66a1b2c3d4e5f6789012cd01',
  adminEmail: 'ops@toofreshtowaste.com',
  adminFirstName: 'Salma',
  action: ACTION,
  targetType: 'establishment',
  targetId: '66a1b2c3d4e5f6789012ef01',
  timestamp: '2026-12-02T17:05:00.000Z',
  ipAddress: '127.0.0.1',
  userAgent: 'jest',
};

jest.mock('@/hooks/use-admin', () => ({
  useAuditLogs: () => ({
    data: { logs: [entry], total: 1, page: 1, totalPages: 1 },
    isLoading: false,
  }),
  useAuditStats: () => ({
    data: { totalActions: 1, actionsByType: { [ACTION]: 1 }, actionsByAdmin: [] },
    isRefetchError: false,
  }),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
});

afterEach(() => {
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderIn(locale: Locale, ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      {ui}
    </NextIntlClientProvider>,
  );
}

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  const label = MESSAGES[locale].dashboard.adminShared.auditActions[ACTION];

  it('the dashboard feed shows the action as its label', () => {
    renderIn(locale, <ActivityFeed activities={[entry]} />);

    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    expect(screen.queryByText(/establishment.publishing.stop.lifted/i)).toBeNull();
  });

  it('the audit log shows the action as its label', () => {
    renderIn(locale, <AdminAuditLogPage />);

    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    expect(screen.queryByText(/establishment.publishing.stop.lifted/i)).toBeNull();
  });
});
