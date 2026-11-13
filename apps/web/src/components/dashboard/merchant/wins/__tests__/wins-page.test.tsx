import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { MerchantWins } from '@/services/dashboard.service';

import { WinsPage } from '../wins-page';

const mockUseMerchantWins = jest.fn();
jest.mock('@/hooks/use-merchant-wins', () => ({
  useMerchantWins: (...args: unknown[]) => mockUseMerchantWins(...args),
}));
jest.mock('@/components/dashboard/organization/location-switcher', () => ({
  LocationSwitcher: () => null,
}));

const TIERS = [
  { name: 'Apprenti', threshold: 0 },
  { name: 'EcoActeur', threshold: 50 },
  { name: 'Ambassadeur', threshold: 150 },
  { name: 'AmbassadeurElite', threshold: 300 },
  { name: 'Legende', threshold: 500 },
];

const wins = (over: Partial<MerchantWins> = {}): MerchantWins => ({
  period: 'month',
  currency: 'TND',
  shopName: 'Boulangerie El Menzah',
  earned: 90,
  shopValue: 180,
  orders: 30,
  unverified: 0,
  bags: 36,
  customers: { total: 23, firstTime: 9, returning: 14 },
  rating: { average: 4.7, count: 31 },
  milestones: {
    bagsSaved: 312,
    current: 'AmbassadeurElite',
    next: 'Legende',
    bagsToNext: 188,
    progress: 6,
    tiers: TIERS.map(t => ({ ...t, reached: t.threshold <= 312 })),
  },
  fund: {
    mine: {
      totalItems: 1,
      items: [{ category: 'TSHIRTS', count: 1 }],
      nextItemProgress: 18,
      contributed: true,
    },
    season: {
      activeCategory: 'PANTS',
      items: [
        { category: 'TSHIRTS', count: 38 },
        { category: 'PANTS', count: 2 },
      ],
      businesses: 41,
    },
  },
  ...over,
});

const loaded = (data: MerchantWins) => ({ data, isLoading: false, refetch: jest.fn() });

const renderPage = (locale: 'en' | 'fr' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={{ en, fr, ar }[locale]}>
      <WinsPage />
    </NextIntlClientProvider>,
  );

describe('My wins page', () => {
  beforeEach(() => mockUseMerchantWins.mockReset());

  it('greets the shop by name and shows the till money against the 0 it would have brought', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins()));
    renderPage();

    expect(
      screen.getByText(
        'Bravo, Boulangerie El Menzah - this month you gave 36 bags a second chance.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId('wins-earned')).toHaveTextContent('90.000');
    expect(screen.getByText(/that food would have brought TND\s0\.000/)).toBeInTheDocument();
  });

  it('greets without a name when several shops are in view', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins({ shopName: null })));
    renderPage();

    expect(
      screen.getByText('Bravo - this month you gave 36 bags a second chance.'),
    ).toBeInTheDocument();
  });

  it('shows the shop value as a value, the commission from the pocket as 0, and the customers split', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins()));
    renderPage();

    expect(screen.getByText('Shop value of the food you saved')).toBeInTheDocument();
    expect(screen.getByTestId('wins-shop-value')).toHaveTextContent('180.000');
    expect(screen.getByTestId('wins-commission')).toHaveTextContent('0.000');
    expect(screen.getByTestId('wins-customers')).toHaveTextContent('23');
    expect(screen.getByText('9 ordered from you for the first time')).toBeInTheDocument();
    expect(screen.getByText('14 came back')).toBeInTheDocument();
    expect(screen.getByText('Rated 4.7 / 5 (31 reviews)')).toBeInTheDocument();
  });

  it('says so when there is no review instead of a rating of 0', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins({ rating: null })));
    renderPage();

    expect(screen.getByText('No review yet')).toBeInTheDocument();
  });

  it('with no sale in the period: the empty hero, no tiles, milestones and the fund still there', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins({ orders: 0, bags: 0, earned: 0 })));
    renderPage();

    expect(screen.getByTestId('wins-empty')).toHaveTextContent(
      'No sale this month yet. Your next bag starts it.',
    );
    expect(screen.queryByTestId('wins-shop-value')).toBeNull();
    expect(screen.getByText('Your milestones')).toBeInTheDocument();
    expect(screen.getByText('Good for others')).toBeInTheDocument();
  });

  it('shows the way to the next tier with a bar', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins()));
    renderPage();

    expect(screen.getByTestId('wins-to-next')).toHaveTextContent('188 bags to Legend');
    expect(screen.getAllByRole('progressbar')[0]).toHaveAttribute('aria-valuenow', '6');
  });

  it('at the last tier: no bar, it says the highest level is reached', () => {
    mockUseMerchantWins.mockReturnValue(
      loaded(
        wins({
          milestones: {
            bagsSaved: 620,
            current: 'Legende',
            next: null,
            bagsToNext: null,
            progress: 100,
            tiers: TIERS.map(t => ({ ...t, reached: true })),
          },
        }),
      ),
    );
    renderPage();

    expect(screen.getByTestId('wins-top-tier')).toHaveTextContent(
      'You reached Legend, the highest level.',
    );
    expect(screen.queryByTestId('wins-to-next')).toBeNull();
  });

  it('the fund: what all shops funded, the business count, then the shop part and its next item', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins()));
    renderPage();

    expect(screen.getByTestId('wins-season')).toHaveTextContent(
      "This season, our shops' sales funded 38 t-shirts and 2 pairs of trousers.",
    );
    expect(
      screen.getByText('Your business is one of the 41 businesses whose sales feed this fund.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('wins-mine')).toHaveTextContent('1 t-shirt');
    expect(screen.getByText('Next pair of trousers: 18% paid by your sales')).toBeInTheDocument();
  });

  it('a shop with no whole item yet, and the fund unreadable: plain sentences, no bar', () => {
    mockUseMerchantWins.mockReturnValue(
      loaded(
        wins({
          fund: {
            mine: { totalItems: 0, items: [], nextItemProgress: 0, contributed: false },
            season: null,
          },
        }),
      ),
    );
    renderPage();

    expect(screen.getByTestId('wins-season-unavailable')).toBeInTheDocument();
    expect(screen.getByTestId('wins-mine')).toHaveTextContent(
      'Not a whole item yet: every sale adds to it.',
    );
    expect(screen.queryByText(/paid by your sales/)).toBeNull();
  });

  it('a manager whose shop has no owner: no "your sales" line', () => {
    mockUseMerchantWins.mockReturnValue(
      loaded(wins({ fund: { mine: null, season: wins().fund.season } })),
    );
    renderPage();

    expect(screen.queryByTestId('wins-mine')).toBeNull();
    expect(screen.getByTestId('wins-season')).toBeInTheDocument();
  });

  it('since joining: the greeting says so, and the one-order customers are "once", not "first time"', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins({ period: 'all' })));
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Since you joined' }));

    expect(
      screen.getByText(
        'Bravo, Boulangerie El Menzah - since you joined, you gave 36 bags a second chance.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('9 ordered from you once')).toBeInTheDocument();
    expect(screen.queryByText(/first time/)).toBeNull();
  });

  it('since joining with no sale: the all-time empty line', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins({ orders: 0, bags: 0, earned: 0 })));
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Since you joined' }));

    expect(screen.getByTestId('wins-empty')).toHaveTextContent('Your first sale starts this.');
  });

  it('sales being verified are said to be checked, not "no sale" left alone', () => {
    mockUseMerchantWins.mockReturnValue(
      loaded(wins({ orders: 0, bags: 0, earned: 0, unverified: 2 })),
    );
    renderPage();

    expect(screen.getByTestId('wins-verifying')).toHaveTextContent(
      '2 sales are being checked. They show here once confirmed.',
    );
  });

  it('no verification line when nothing is being checked', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins()));
    renderPage();

    expect(screen.queryByTestId('wins-verifying')).toBeNull();
  });

  it('leaves out a customer line with nobody in it', () => {
    mockUseMerchantWins.mockReturnValue(
      loaded(wins({ customers: { total: 4, firstTime: 4, returning: 0 } })),
    );
    renderPage();

    expect(screen.getByText('4 ordered from you for the first time')).toBeInTheDocument();
    expect(screen.queryByText(/came back/)).toBeNull();
  });

  it('a shop that has not fed the fund yet is not told it is "one of" the businesses', () => {
    const season = wins().fund.season;
    mockUseMerchantWins.mockReturnValue(
      loaded(
        wins({
          fund: {
            mine: { totalItems: 0, items: [], nextItemProgress: 0, contributed: false },
            season,
          },
        }),
      ),
    );
    renderPage();

    expect(screen.getByTestId('wins-businesses')).toHaveTextContent(
      'The sales of 41 businesses feed this fund.',
    );
  });

  it('no business line when no business has fed the fund', () => {
    const season = wins().fund.season;
    mockUseMerchantWins.mockReturnValue(
      loaded(wins({ fund: { mine: null, season: season && { ...season, businesses: 0 } } })),
    );
    renderPage();

    expect(screen.queryByTestId('wins-businesses')).toBeNull();
  });

  it('loading: a skeleton, no figure', () => {
    mockUseMerchantWins.mockReturnValue({ data: undefined, isLoading: true, refetch: jest.fn() });
    renderPage();

    expect(screen.getByTestId('wins-skeleton')).toBeInTheDocument();
    expect(screen.queryByTestId('wins-earned')).toBeNull();
  });

  it('failed: a translated message and a retry that refetches', () => {
    const refetch = jest.fn();
    mockUseMerchantWins.mockReturnValue({ data: undefined, isLoading: false, refetch });
    renderPage();

    const error = screen.getByTestId('wins-error');
    expect(error).toHaveTextContent('We could not load your wins right now.');
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('switching to "Since you joined" asks for the all-time figures', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins()));
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Since you joined' }));

    expect(mockUseMerchantWins).toHaveBeenLastCalledWith('all');
  });

  it.each(['fr', 'ar'] as const)('renders in %s with no raw key', locale => {
    mockUseMerchantWins.mockReturnValue(loaded(wins()));
    const { container } = renderPage(locale);

    expect(container.textContent).not.toMatch(/merchantWins\.|dashboard\./);
  });

  it('Arabic uses its plural forms for the bags', () => {
    mockUseMerchantWins.mockReturnValue(loaded(wins({ bags: 2, shopName: null })));
    renderPage('ar');

    expect(screen.getByText('برافو - هذا الشهر منحت كيسين فرصة ثانية.')).toBeInTheDocument();
  });
});
