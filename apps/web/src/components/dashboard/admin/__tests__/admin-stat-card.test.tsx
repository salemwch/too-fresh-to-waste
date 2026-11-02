import { render, screen, within } from '@testing-library/react';
import { Flag, Store } from 'lucide-react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import type { ReactElement } from 'react';

import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import ar from '@/messages/ar.json';

import { AdminKpiRow, type KpiItem } from '../admin-kpi-row';
import { AdminStatCard } from '../admin-stat-card';

/**
 * The "Not up to date" line: a card whose refresh failed keeps its last figure
 * (TanStack Query keeps `data`) and says so. Pages pass `isRefetchError`; the
 * page specs drive that through a real failed refetch, this one the card's
 * own rules.
 */

const MESSAGES = { en, fr, ar } as const;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderIn(ui: ReactElement, locale: keyof typeof MESSAGES = 'en') {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      onError={error => intlErrors.push(error)}
    >
      {ui}
    </NextIntlClientProvider>,
  );
}

describe('AdminStatCard', () => {
  it.each(['en', 'fr', 'ar'] as const)(
    'stale (%s): the value stays and one line says it is not up to date',
    locale => {
      renderIn(
        <AdminStatCard label='Reports' value={7} icon={Flag} hint='Waiting' stale />,
        locale,
      );

      expect(screen.getByText('7')).toBeInTheDocument();
      expect(screen.getByText('Waiting')).toBeInTheDocument();
      expect(screen.getByText(MESSAGES[locale].adminDashboard.stale)).toBeInTheDocument();
    },
  );

  it('fresh: no stale line', () => {
    renderIn(<AdminStatCard label='Reports' value={7} icon={Flag} />);
    expect(screen.queryByText(en.adminDashboard.stale)).toBeNull();
  });

  it('loading: no stale line under a skeleton, there is no figure to qualify', () => {
    renderIn(<AdminStatCard label='Reports' value={7} icon={Flag} loading stale />);
    expect(screen.queryByText(en.adminDashboard.stale)).toBeNull();
  });
});

describe('AdminKpiRow', () => {
  const items: KpiItem[] = [
    { label: 'Open', value: '3', icon: Flag },
    { label: 'Merchants', value: '4', icon: Store, stale: true },
  ];

  /** The card a label heads. */
  const card = (label: string) =>
    screen.getByText(label).parentElement?.parentElement as HTMLElement;

  it('marks only the item whose own query failed to refresh', () => {
    renderIn(<AdminKpiRow items={items} />);
    expect(within(card('Merchants')).getByText(en.adminDashboard.stale)).toBeInTheDocument();
    expect(within(card('Open')).queryByText(en.adminDashboard.stale)).toBeNull();
  });

  it('marks every item when the one query behind the row failed to refresh', () => {
    renderIn(<AdminKpiRow items={items} stale />);
    expect(within(card('Open')).getByText(en.adminDashboard.stale)).toBeInTheDocument();
    expect(within(card('Merchants')).getByText(en.adminDashboard.stale)).toBeInTheDocument();
  });

  it('a fresh row says nothing', () => {
    renderIn(<AdminKpiRow items={[{ label: 'Open', value: '3', icon: Flag }]} />);
    expect(screen.queryByText(en.adminDashboard.stale)).toBeNull();
  });
});
