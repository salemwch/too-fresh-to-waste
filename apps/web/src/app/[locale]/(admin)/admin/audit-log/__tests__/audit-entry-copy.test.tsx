/**
 * The audit log reads in the admin's language: the row (when, what it is
 * about, its severity) and the entry's drawer. "Event Info", "Target Type",
 * "IP Address", "Before:", "3h ago" and the raw `establishment` target used
 * to stay English in French and Arabic.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { AuditLogItem } from '@/types/admin';

import AdminAuditLogPage from '../page';

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
  usePathname: () => '/admin/audit-log',
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

let mockLogs: AuditLogItem[] = [];

jest.mock('@/hooks/use-admin', () => ({
  useAuditLogs: () => ({
    data: { logs: mockLogs, total: mockLogs.length, totalPages: 1 },
    isLoading: false,
  }),
  useAuditStats: () => ({ data: undefined, isRefetchError: false }),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const SUSPENDED: AuditLogItem = {
  id: 'log-1',
  adminId: 'admin-1',
  adminEmail: 'ops@toofreshtowaste.com',
  adminFirstName: 'Ops',
  action: 'user_suspended',
  targetType: 'user',
  targetId: '66a1b2c3d4e5f6789012cd01',
  previousValue: { status: 'active' },
  newValue: { status: 'suspended' },
  reason: 'Repeated no-shows',
  timestamp: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  ipAddress: '127.0.0.1',
  userAgent: 'jest',
};

/** What a French or Arabic admin read in English before; none of it may show there now. */
const FORMER_ENGLISH = [
  'Event Info',
  'Target ID',
  'Target Type',
  'IP Address',
  'Before:',
  'After:',
  'Changes',
  'h ago',
  'Just now',
  'security',
];

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  mockLogs = [SUSPENDED];
});

afterEach(() => {
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage(locale: Locale) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <AdminAuditLogPage />
    </NextIntlClientProvider>,
  );
}

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  const t = MESSAGES[locale].adminAuditLog;
  const shared = MESSAGES[locale].dashboard.adminShared;

  it('the row names what the entry is about and how severe it is', () => {
    renderPage(locale);

    expect(screen.getAllByText(shared.targetTypes.user).length).toBeGreaterThan(0);
    expect(screen.getAllByText(shared.auditCategories.security).length).toBeGreaterThan(0);
  });

  it("the entry's drawer is labelled in the language", () => {
    renderPage(locale);
    fireEvent.click(screen.getByRole('button', { name: t.viewEntry }));

    const drawer = within(screen.getByRole('dialog', { name: t.drawer.title }));
    for (const label of [
      t.drawer.eventInfo,
      t.drawer.admin,
      t.drawer.targetId,
      t.drawer.targetType,
      t.drawer.ipAddress,
      t.drawer.reason,
      t.drawer.changes,
      t.drawer.before,
      t.drawer.after,
    ]) {
      expect(drawer.getByText(label)).toBeInTheDocument();
    }
    expect(drawer.getAllByText(shared.auditActions.user_suspended).length).toBeGreaterThan(0);
    expect(drawer.getByText(shared.targetTypes.user)).toBeInTheDocument();
  });
});

describe.each(['fr', 'ar'] as const)('in %s, nothing stays English', locale => {
  it('in the row or the drawer', () => {
    renderPage(locale);
    fireEvent.click(screen.getByRole('button', { name: MESSAGES[locale].adminAuditLog.viewEntry }));

    const text = document.body.textContent ?? '';
    for (const english of FORMER_ENGLISH) {
      expect(text).not.toContain(english);
    }
  });
});
