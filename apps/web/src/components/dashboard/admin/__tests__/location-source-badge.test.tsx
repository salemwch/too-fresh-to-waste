/**
 * "Added by hand" on the admin review: shown for a business the merchant typed
 * in (`locationSource: 'manual'`), never for a Google Maps business, and an
 * establishment from before the field (no `locationSource`) reads as Google.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import AdminEstablishmentsPage from '@/app/[locale]/(admin)/admin/establishments/page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { AdminEstablishment, AdminEstablishmentDetail } from '@/types/admin';
import {
  adminEstablishment,
  adminEstablishmentDetail,
} from '@/test-support/admin-establishment-fixtures';

import { LocationSourceBadge } from '../location-source-badge';

const establishment = (id: string, extra: Partial<AdminEstablishment>): AdminEstablishment =>
  adminEstablishment({ id, name: `Shop ${id}`, ...extra });

let mockPending: AdminEstablishment[] = [];
let mockDetail: AdminEstablishmentDetail | undefined;

// Every admin hook answers "nothing yet" except the two this review reads.
jest.mock('@/hooks/use-admin', () => {
  const idle = () => ({ data: undefined, isLoading: false, mutate: jest.fn(), isPending: false });
  return new Proxy(
    {},
    {
      get: (_target, name) => {
        if (name === '__esModule') return true;
        if (name === 'usePendingApprovals') {
          return () => ({ data: mockPending, isLoading: false });
        }
        if (name === 'useEstablishmentOverview') {
          return () => ({ data: { pending: mockPending.length }, isLoading: false });
        }
        if (name === 'useEstablishmentDetail') {
          return (id: string | null) => ({
            data: id ? mockDetail : undefined,
            isLoading: false,
          });
        }
        return idle;
      },
    },
  );
});

const t = en.dashboard.admin.establishments;

function renderWith(node: React.ReactNode, locale: 'en' | 'fr' | 'ar' = 'en') {
  const messages = { en, fr, ar }[locale];
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      {node}
    </NextIntlClientProvider>,
  );
}

describe('LocationSourceBadge', () => {
  it.each([
    ['manual', true],
    ['google_places', false],
    [undefined, false],
  ] as const)('locationSource %s: shown %s', (source, shown) => {
    renderWith(<LocationSourceBadge source={source} />);
    expect(screen.queryByText(t.addedByHand) !== null).toBe(shown);
  });

  it.each(['fr', 'ar'] as const)('is written in %s', locale => {
    const messages = { fr, ar }[locale];
    renderWith(<LocationSourceBadge source='manual' />, locale);
    const badge = screen.getByText(messages.dashboard.admin.establishments.addedByHand);
    expect(badge).toHaveAttribute('title', messages.dashboard.admin.establishments.addedByHandHint);
  });
});

describe('pending-approval review', () => {
  beforeEach(() => {
    mockPending = [
      establishment('a', {
        locationSource: 'manual',
        address: { ...adminEstablishment().address, city: 'Sfax' },
      }),
      establishment('b', { locationSource: 'google_places' }),
      establishment('c', {}),
    ];
    mockDetail = undefined;
  });

  it('marks only the business added by hand', () => {
    renderWith(<AdminEstablishmentsPage />);
    expect(screen.getAllByText(t.addedByHand)).toHaveLength(1);
    const card = screen.getByText('Shop a').closest('div.rounded-lg') as HTMLElement;
    expect(within(card).getByText(t.addedByHand)).toBeInTheDocument();
  });

  it('shows the badge in the review sheet of a manual business', () => {
    mockDetail = adminEstablishmentDetail({ id: 'a', name: 'Shop a', locationSource: 'manual' });
    renderWith(<AdminEstablishmentsPage />);
    fireEvent.click(screen.getAllByRole('button', { name: t.actions.view })[0]!);
    expect(screen.getAllByText(t.addedByHand)).toHaveLength(2);
  });
});
