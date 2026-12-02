/**
 * The establishment sheet shows what the API sends, in the admin's language.
 *
 * It used to read fields the API never sent (`contactEmail`, `rating`,
 * `orderCompletionRate`, `pickupRate`, a stats `averageRating`), so the
 * contact read "—", the rating and pickup rate never showed, and the
 * completion rate was blank, while every label on it ("Recent Activity",
 * "Subscription", "Total Orders", "No activity found") stayed English in
 * French and Arabic. The types are now generated from the API, and this suite
 * drives the sheet with that shape.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import AdminEstablishmentsPage from '@/app/[locale]/(admin)/admin/establishments/page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { adminEstablishmentDetail } from '@/test-support/admin-establishment-fixtures';
import type { AdminEstablishmentDetail, AuditLogItem, EstablishmentStats } from '@/types/admin';

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let mockDetail: AdminEstablishmentDetail;
let mockStats: EstablishmentStats | undefined;
let mockActivity: AuditLogItem[] = [];

jest.mock('@/hooks/use-admin', () => {
  const idle = () => ({ data: undefined, isLoading: false, mutate: jest.fn(), isPending: false });
  return new Proxy(
    {},
    {
      get: (_target, name) => {
        if (name === '__esModule') return true;
        // The pending card is the way into the detail sheet.
        if (name === 'usePendingApprovals') {
          return () => ({ data: [mockDetail], isLoading: false });
        }
        if (name === 'useEstablishmentDetail') {
          return (id: string | null) => ({ data: id ? mockDetail : undefined, isLoading: false });
        }
        if (name === 'useEstablishmentStats') {
          return (id: string | null) => ({ data: id ? mockStats : undefined, isLoading: false });
        }
        if (name === 'useEstablishmentActivity') {
          return (id: string | null) => ({ data: id ? mockActivity : undefined, isLoading: false });
        }
        return idle;
      },
    },
  );
});

const STATS: EstablishmentStats = {
  totalOrders: 8,
  completedOrders: 6,
  cancelledOrders: 2,
  completionRate: 75,
  totalRevenue: 54,
  averageOrderValue: 9,
  totalOffers: 7,
  activeOffers: 3,
  soldOutOffers: 2,
  expiredOffers: 1,
  periodStart: '2026-11-02T00:00:00.000Z',
  periodEnd: '2026-12-02T00:00:00.000Z',
};

const APPROVED: AuditLogItem = {
  id: 'log-1',
  adminId: 'admin-1',
  adminEmail: 'ops@toofreshtowaste.com',
  adminFirstName: 'Ops',
  action: 'establishment_approved',
  targetType: 'establishment',
  targetId: 'a',
  timestamp: '2026-12-01T09:00:00.000Z',
  ipAddress: '127.0.0.1',
  userAgent: 'jest',
};

/** What a French or Arabic admin read in English before; none of it may show there now. */
const FORMER_ENGLISH = [
  'Recent Activity',
  'Last Order',
  'Owner Login',
  'Subscription',
  'Extend Trial',
  'Mark as Paid',
  'Verify Documents',
  'Total Orders',
  'Completion Rate',
  'Avg Order Value',
  'Pickup Rate',
  'No activity found',
  'No stats available',
  'establishment approved',
];

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  mockDetail = adminEstablishmentDetail({
    name: 'Boulangerie Lac',
    email: 'contact@boulangerie-lac.tn',
    phone: '+21698111222',
    averageRating: 4.5,
    totalReviews: 12,
    subscriptionStatus: 'paid',
    lastOrderAt: '2026-12-01T18:00:00.000Z',
    owner: { id: 'o', firstName: 'Salma', lastName: 'Trabelsi', email: 'salma@example.tn' },
  });
  mockStats = STATS;
  mockActivity = [APPROVED];
});

afterEach(() => {
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function openDetail(locale: Locale) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <AdminEstablishmentsPage />
    </NextIntlClientProvider>,
  );
  const t = MESSAGES[locale].dashboard.admin.establishments;
  fireEvent.click(screen.getAllByRole('button', { name: t.actions.view })[0]!);
  return within(screen.getByRole('dialog'));
}

function openTab(sheet: ReturnType<typeof within>, name: string) {
  fireEvent.mouseDown(sheet.getByRole('tab', { name }), { button: 0 });
}

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  const t = MESSAGES[locale].dashboard.admin.establishments;
  const typeLabels = MESSAGES[locale].dashboard.adminShared.establishmentTypes;
  const actionLabels = MESSAGES[locale].dashboard.adminShared.auditActions;

  it('the info tab shows the contact, the owner, the type and the plan', () => {
    const sheet = openDetail(locale);

    expect(sheet.getByText('contact@boulangerie-lac.tn')).toBeInTheDocument();
    expect(sheet.getByText('+21698111222')).toBeInTheDocument();
    expect(sheet.getByText('Salma Trabelsi · salma@example.tn')).toBeInTheDocument();
    expect(sheet.getByText(typeLabels.bakery)).toBeInTheDocument();
    expect(sheet.getByText(t.detail.ratingLabel)).toBeInTheDocument();
    expect(sheet.getByText(t.detail.recentActivity)).toBeInTheDocument();
    expect(sheet.getByText(t.detail.subscriptionStatus.paid)).toBeInTheDocument();
  });

  it('the stats tab shows the period counts under their labels', () => {
    const sheet = openDetail(locale);
    openTab(sheet, t.detail.tabs.stats);

    for (const label of [
      t.detail.stats.totalOrders,
      t.detail.stats.completedOrders,
      t.detail.stats.cancelledOrders,
      t.detail.stats.completionRate,
      t.detail.stats.totalRevenue,
      t.detail.stats.averageOrderValue,
      t.detail.stats.soldOutOffers,
      t.detail.stats.expiredOffers,
    ]) {
      expect(sheet.getByText(label)).toBeInTheDocument();
    }
  });

  it('the activity tab names each action in words', () => {
    const sheet = openDetail(locale);
    openTab(sheet, t.detail.tabs.activity);

    expect(sheet.getByText(actionLabels.establishment_approved)).toBeInTheDocument();
    expect(sheet.queryByText(/establishment_approved/)).not.toBeInTheDocument();
  });

  it('no stats and no activity say so', () => {
    mockStats = undefined;
    mockActivity = [];
    const sheet = openDetail(locale);

    openTab(sheet, t.detail.tabs.stats);
    expect(sheet.getByText(t.detail.stats.empty)).toBeInTheDocument();
    openTab(sheet, t.detail.tabs.activity);
    expect(sheet.getByText(t.detail.noActivity)).toBeInTheDocument();
  });
});

describe.each(['fr', 'ar'] as const)('in %s, nothing stays English', locale => {
  const t = MESSAGES[locale].dashboard.admin.establishments;

  it.each(['info', 'stats', 'activity'] as const)('on the %s tab', tab => {
    const sheet = openDetail(locale);
    openTab(sheet, t.detail.tabs[tab]);

    const text = screen.getByRole('dialog').textContent ?? '';
    for (const english of FORMER_ENGLISH) {
      expect(text).not.toContain(english);
    }
  });
});

describe('the figures, in English', () => {
  it('reads the rating with its review count, and the completion rate as a percent', () => {
    const sheet = openDetail('en');

    expect(sheet.getByText('4.5 / 5 (12 reviews)')).toBeInTheDocument();
    openTab(sheet, en.dashboard.admin.establishments.detail.tabs.stats);
    expect(sheet.getByText('75%')).toBeInTheDocument();
    expect(sheet.getByText('from 12 reviews')).toBeInTheDocument();
  });

  it('an establishment nobody reviewed shows no rating row', () => {
    mockDetail = { ...mockDetail, averageRating: 0, totalReviews: 0 };
    const sheet = openDetail('en');

    expect(
      sheet.queryByText(en.dashboard.admin.establishments.detail.ratingLabel),
    ).not.toBeInTheDocument();
  });

  it('an establishment whose owner account is gone shows no owner row', () => {
    mockDetail = { ...mockDetail, owner: null };
    const sheet = openDetail('en');

    expect(
      sheet.queryByText(en.dashboard.admin.establishments.detail.owner),
    ).not.toBeInTheDocument();
    expect(sheet.getByText('contact@boulangerie-lac.tn')).toBeInTheDocument();
  });
});
