/**
 * The establishment's detail shows today's stop of its publications (an
 * administrator cancelled one of its offers) with the way to lift it, and
 * nothing when no stop holds: the backend sends `publishingStop` null then.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import AdminEstablishmentsPage from '@/app/[locale]/(admin)/admin/establishments/page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { AdminEstablishmentDetail, AdminPublishingStop } from '@/types/admin';
import { adminEstablishmentDetail } from '@/test-support/admin-establishment-fixtures';

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let mockDetail: AdminEstablishmentDetail;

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
        return idle;
      },
    },
  );
});

const establishment = (
  publishingStop: AdminPublishingStop | null | undefined,
): AdminEstablishmentDetail => {
  const detail = adminEstablishmentDetail({ name: 'Boulangerie Lac', isVerified: true });
  if (publishingStop !== undefined) return { ...detail, publishingStop };
  // An API from before the field (the web can deploy ahead of it) sends none.
  // Safe: only the page's own `publishingStop` check reads what is left out.
  const { publishingStop: _absent, ...older } = detail;
  return older as AdminEstablishmentDetail;
};

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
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
  return screen.getByRole('dialog');
}

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  const stopCopy = MESSAGES[locale].dashboard.admin.establishments.publishingStop;

  it('a stopped establishment shows the stop and the way to lift it', () => {
    mockDetail = establishment({
      at: '2026-12-02T17:00:00.000Z',
      cancelledOfferId: '66a1b2c3d4e5f6789012cd01',
      cancelledOfferTitle: 'Panier du soir',
      stoppedByEmail: 'ops@toofreshtowaste.com',
    });

    const sheet = within(openDetail(locale));

    const panel = within(sheet.getByRole('region', { name: stopCopy.title }));
    expect(panel.getByRole('button', { name: stopCopy.lift })).toBeInTheDocument();
  });

  it.each([
    ['null', null],
    ['absent (a read from another route)', undefined],
  ])('no stop (%s) shows nothing about it', (_label, publishingStop) => {
    mockDetail = establishment(publishingStop);

    const sheet = within(openDetail(locale));

    expect(sheet.queryByRole('region', { name: stopCopy.title })).toBeNull();
    expect(sheet.queryByRole('button', { name: stopCopy.lift })).toBeNull();
  });
});
