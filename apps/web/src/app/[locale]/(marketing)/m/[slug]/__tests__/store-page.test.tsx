/**
 * The public store page (`/m/[slug]`, `.claude/work/merchant-impact-social-proof.md`
 * PR B), rendered from the real server components with the real messages in
 * en, fr and ar.
 *
 * What must hold, for every value the API's page DTO allows: customers served
 * and people helped below the 50 floor (null), no rating, no city, empty fund
 * groups, a store that stopped trading, a store with nothing sold yet. The
 * people-helped formula sits beside its number, every impact figure is
 * labelled an estimate, and the sources are the shared methodology's figures
 * and links, never a copy.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';

import { IMPACT_METHODOLOGY, IMPACT_METHODOLOGY_SOURCES } from '@foodwaste/shared';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { newStoreFixture, storePageFixture } from '@/test-support/public-merchant-fixtures';

import { StorePage } from '../_components/StorePage';

import type { PublicMerchantProfile } from '@/lib/public-api';
import type { ComponentProps, ReactNode } from 'react';

jest.mock('next-intl/server', () => {
  const intl = jest.requireActual<typeof import('next-intl')>('next-intl');
  const all = {
    en: jest.requireActual<object>('@/messages/en.json'),
    fr: jest.requireActual<object>('@/messages/fr.json'),
    ar: jest.requireActual<object>('@/messages/ar.json'),
  };
  return {
    getTranslations: async ({
      locale,
      namespace,
    }: {
      locale: 'en' | 'fr' | 'ar';
      namespace: string;
    }) =>
      Promise.resolve(
        intl.createTranslator({ locale, messages: all[locale], namespace: namespace as never }),
      ),
  };
});
jest.mock('@/components/sections/AppDownloadButton', () => ({
  AppDownloadButton: ({ children, className }: { children: ReactNode; className?: string }) => (
    <a href='https://play.google.com/store' className={className}>
      {children}
    </a>
  ),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

type Locale = 'en' | 'fr' | 'ar';
const MESSAGES = { en, fr, ar } as const;

async function renderStore(store: PublicMerchantProfile, locale: Locale = 'en') {
  const ui = await StorePage({ store, locale });
  return render(ui);
}

const text = (container: HTMLElement) => container.textContent ?? '';

describe('a trading store past the floor', () => {
  it('says who it is: name, type, city, partner month, level and rating', async () => {
    await renderStore(storePageFixture());

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Boulangerie El Menzah');
    expect(screen.getByText('Bakery · Ariana')).toBeInTheDocument();
    expect(screen.getByText('Partner since October 2026')).toBeInTheDocument();
    expect(screen.getByText('Level: Ambassador')).toBeInTheDocument();
    expect(screen.getAllByText('4.7 / 5 · 38 reviews').length).toBeGreaterThan(0);
  });

  describe('its photo', () => {
    const PHOTO = 'https://abcd.supabase.co/storage/v1/object/public/uploads/establishments/a.webp';
    const avatarOf = (container: HTMLElement) =>
      container.querySelector('#store-name')?.closest('section')?.querySelector('img') ?? null;

    it('shows the first of its photos, unannounced (the name is beside it)', async () => {
      const { container } = await renderStore(
        storePageFixture({ images: [PHOTO, `${PHOTO}?second`] }),
      );
      const img = avatarOf(container);
      expect(img).not.toBeNull();
      expect(decodeURIComponent(img?.getAttribute('src') ?? '')).toContain(PHOTO);
      expect(img).toHaveAttribute('alt', '');
      expect(img).not.toHaveAttribute('loading', 'lazy');
    });

    it.each([
      ['no photo', []],
      ['a photo the optimiser may not fetch', ['https://res.cloudinary.com/x/image/upload/a.jpg']],
    ])('shows its initial when it has %s', async (_, images) => {
      const { container } = await renderStore(storePageFixture({ images }));
      expect(avatarOf(container)).toBeNull();
      const hero = container.querySelector('#store-name')?.closest('section') as HTMLElement;
      expect(within(hero).getByText('B')).toHaveAttribute('aria-hidden', 'true');
    });

    it('falls back to its initial when the photo fails to load', async () => {
      const { container } = await renderStore(storePageFixture({ images: [PHOTO] }));
      const img = avatarOf(container) as HTMLImageElement;
      fireEvent.error(img);
      expect(avatarOf(container)).toBeNull();
    });
  });

  it('carries the Founding Partner 2026 badge', async () => {
    await renderStore(storePageFixture());
    expect(screen.getByText('Founding Partner 2026')).toBeInTheDocument();
  });

  it('leads with meals, labelled an estimate', async () => {
    await renderStore(storePageFixture());
    const meals = screen.getByText('1,187 meals');
    expect(meals.closest('[data-figure="meals"]')).toHaveTextContent('estimate');
  });

  it('prints the people-helped formula beside the number, labelled an estimate', async () => {
    await renderStore(storePageFixture());

    const people = screen.getByText('172').closest('[data-figure="people"]') as HTMLElement;
    expect(people).toHaveTextContent('people helped');
    expect(people).toHaveTextContent('estimate');
    const formula = within(people).getByText(en.storePage.peopleFormula);
    expect(
      screen.getByText('172').closest('[aria-describedby]')?.getAttribute('aria-describedby'),
    ).toBe(formula.id);
  });

  it('shows customers served as a count, with no estimate label', async () => {
    await renderStore(storePageFixture());
    const customers = screen.getByText('168').closest('[data-figure="customers"]') as HTMLElement;
    expect(customers).toHaveTextContent('customers served');
    expect(customers).not.toHaveTextContent('estimate');
  });

  it('lists what its sales funded for children, and nothing yet for the elderly', async () => {
    await renderStore(storePageFixture());

    const children = screen.getByRole('region', { name: 'Children' });
    expect(within(children).getByText('3 t-shirts')).toBeInTheDocument();
    expect(within(children).getByText('1 pair of trousers')).toBeInTheDocument();
    const elderly = screen.getByRole('region', { name: 'The elderly' });
    expect(within(elderly).getByText('Nothing yet.')).toBeInTheDocument();
  });

  it('says the fund comes from our share, never that the shop donated', async () => {
    const { container } = await renderStore(storePageFixture());
    expect(text(container)).toContain('our share of the sale');
    expect(text(container)).not.toMatch(/donat/i);
  });

  it('puts the planet last, every figure an estimate', async () => {
    await renderStore(storePageFixture());

    const planet = screen.getByRole('region', { name: /The planet/ });
    expect(planet).toHaveTextContent('estimate');
    expect(within(planet).getByText('498.6 kg')).toBeInTheDocument();
    expect(within(planet).getByText('1,246.5 kg')).toBeInTheDocument();
    expect(within(planet).getByText('94,734 L')).toBeInTheDocument();
    expect(within(planet).getByText('56.66 years')).toBeInTheDocument();
    // Order: the people blocks come before the planet in the document.
    const children = screen.getByRole('region', { name: 'Children' });
    expect(
      children.compareDocumentPosition(planet) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows its live offers and the app', async () => {
    await renderStore(storePageFixture());
    expect(screen.getByText('3 bags on sale now')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get the app' })).toBeInTheDocument();
  });

  it('shows highlights as chips and an old written comment as written', async () => {
    await renderStore(storePageFixture());
    const reviews = screen.getByRole('region', { name: 'What customers say' });

    expect(within(reviews).getByText('Yassine B.')).toBeInTheDocument();
    expect(within(reviews).getByText('Delicious food')).toBeInTheDocument();
    expect(within(reviews).getByText('Great value')).toBeInTheDocument();
    expect(within(reviews).getByText('Pain encore chaud à 19h')).toBeInTheDocument();
    expect(within(reviews).getByText('A customer')).toBeInTheDocument();
    expect(within(reviews).getByText(en.storePage.reviews.note)).toBeInTheDocument();
    expect(within(reviews).getByLabelText('5 out of 5 stars')).toBeInTheDocument();
  });
});

describe('the sources are the shared methodology', () => {
  it.each(['en', 'fr', 'ar'] as const)(
    '%s: figures from IMPACT_METHODOLOGY, links to its sources',
    async locale => {
      const { container } = await renderStore(storePageFixture(), locale);
      const figure = (value: number) => new Intl.NumberFormat(locale).format(value);

      for (const value of [
        IMPACT_METHODOLOGY.co2KgPerKg,
        IMPACT_METHODOLOGY.waterLitresPerKg,
        IMPACT_METHODOLOGY.gramsPerMeal,
        IMPACT_METHODOLOGY.co2KgPerTreeYear,
      ]) {
        expect(text(container)).toContain(figure(value));
      }
      const hrefs = [...container.querySelectorAll('a')].map(a => a.getAttribute('href'));
      expect(hrefs).toEqual(
        expect.arrayContaining([
          IMPACT_METHODOLOGY_SOURCES.fao2013,
          IMPACT_METHODOLOGY_SOURCES.wrapMeals,
          IMPACT_METHODOLOGY_SOURCES.europeanCommissionTrees,
        ]),
      );
    },
  );
});

describe('every null the page DTO allows', () => {
  it('below the 50 floor: neither customers nor people helped, meals still lead', async () => {
    const { container } = await renderStore(
      storePageFixture({ customersServed: null, peopleHelped: null }),
    );
    expect(container.querySelector('[data-figure="customers"]')).toBeNull();
    expect(container.querySelector('[data-figure="people"]')).toBeNull();
    expect(text(container)).not.toContain(en.storePage.peopleFormula);
    expect(screen.getByText('1,187 meals')).toBeInTheDocument();
  });

  it('no rating: says so, and shows no highlights block note', async () => {
    const { container } = await renderStore(storePageFixture({ rating: null, testimonials: [] }));
    expect(screen.getAllByText('No review yet').length).toBeGreaterThan(0);
    expect(screen.getByText('No review to show yet.')).toBeInTheDocument();
    expect(text(container)).not.toContain(en.storePage.reviews.note);
  });

  it('no city: the type alone, no stray separator', async () => {
    await renderStore(storePageFixture({ city: null }));
    expect(screen.getByText('Bakery')).toBeInTheDocument();
    expect(screen.queryByText(/·\s*$/)).toBeNull();
  });

  it('no fund item at all: both groups empty and the fund line', async () => {
    await renderStore(storePageFixture({ fund: { totalItems: 0, children: [], elderly: [] } }));
    expect(screen.getAllByText('Nothing yet.')).toHaveLength(2);
    expect(screen.getByText(en.storePage.helped.fundEmpty)).toBeInTheDocument();
  });

  it('medicine but no children items yet', async () => {
    await renderStore(
      storePageFixture({
        fund: { totalItems: 2, children: [], elderly: [{ category: 'MEDICINE', count: 2 }] },
      }),
    );
    const elderly = screen.getByRole('region', { name: 'The elderly' });
    expect(within(elderly).getByText('2 medicine packs')).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Children' })).getByText('Nothing yet.'),
    ).toBeInTheDocument();
  });

  it('every fund category reads as words', async () => {
    const { container } = await renderStore(
      storePageFixture({
        fund: {
          totalItems: 15,
          children: [
            { category: 'TSHIRTS', count: 1 },
            { category: 'PANTS', count: 2 },
            { category: 'SHOES', count: 3 },
            { category: 'CHILDREN_STUDIES', count: 4 },
          ],
          elderly: [{ category: 'MEDICINE', count: 5 }],
        },
      }),
    );
    for (const words of [
      '1 t-shirt',
      '2 pairs of trousers',
      '3 pairs of shoes',
      '4 school kits',
      '5 medicine packs',
    ]) {
      expect(text(container)).toContain(words);
    }
  });

  it('not trading: no offers, the page and its history stay', async () => {
    const { container } = await renderStore(storePageFixture({ trading: false, liveOffers: 0 }));
    expect(screen.getByText(en.storePage.offers.stopped)).toBeInTheDocument();
    expect(text(container)).not.toMatch(/on sale now/);
    expect(screen.getByText('1,187 meals')).toBeInTheDocument();
  });

  it('trading with nothing on sale right now', async () => {
    await renderStore(storePageFixture({ liveOffers: 0 }));
    expect(screen.getByText(en.storePage.offers.none)).toBeInTheDocument();
  });

  it('a store with nothing sold yet: its empty state, never "0 meals"', async () => {
    const { container } = await renderStore(newStoreFixture());
    expect(screen.getByText(en.storePage.newStore)).toBeInTheDocument();
    expect(text(container)).not.toMatch(/\b0 meals\b/);
    expect(container.querySelector('[data-figure="meals"]')).toBeNull();
    expect(screen.queryByText('Founding Partner 2026')).toBeNull();
  });

  it('sales too small to round to a meal: no "0 meals" headline, and not the new-store line', async () => {
    const { container } = await renderStore(
      storePageFixture({ impact: { ...storePageFixture().impact, mealsRecovered: 0 } }),
    );
    expect(container.querySelector('[data-figure="meals"]')).toBeNull();
    expect(text(container)).not.toMatch(/0 meals/);
    expect(text(container)).not.toContain(en.storePage.newStore);
  });

  it('a store with nothing sold yet: the planet says nothing yet, never a card of zeros', async () => {
    await renderStore(newStoreFixture());
    const planet = screen.getByRole('region', { name: /The planet/ });
    expect(within(planet).getByText('Nothing yet.')).toBeInTheDocument();
    expect(planet).not.toHaveTextContent(/0 (kg|L|years)/);
    expect(planet).not.toHaveTextContent('estimate');
  });

  it('a fund category this build has no words for is left out, never a raw key', async () => {
    const { container } = await renderStore(
      storePageFixture({
        fund: {
          totalItems: 4,
          children: [
            { category: 'TSHIRTS', count: 3 },
            { category: 'BOOKS' as never, count: 1 },
          ],
          elderly: [{ category: 'BLANKETS' as never, count: 2 }],
        },
      }),
    );
    expect(text(container)).toContain('3 t-shirts');
    expect(text(container)).not.toMatch(/BOOKS|BLANKETS|items.|undefined/);
    expect(
      within(screen.getByRole('region', { name: 'The elderly' })).getByText('Nothing yet.'),
    ).toBeInTheDocument();
  });

  it('one tree-year and one litre read as such, in English and Arabic', async () => {
    const one = storePageFixture({
      impact: { ...storePageFixture().impact, treeYears: 1, waterLitres: 1 },
    });
    await renderStore(one);
    expect(screen.getByText('1 year')).toBeInTheDocument();
    const { container } = render(
      await StorePage({
        store: storePageFixture({
          impact: { ...storePageFixture().impact, treeYears: 5, waterLitres: 5 },
        }),
        locale: 'ar',
      }),
    );
    expect(text(container)).toMatch(/سنوات/);
    expect(text(container)).toMatch(/لترات/);
  });

  it('an unknown level, type or partner month is left out, never shown raw', async () => {
    const { container } = await renderStore(
      storePageFixture({ tier: 'Mythique', type: 'spaceport', partnerSince: '' }),
    );
    expect(text(container)).not.toMatch(/Mythique|spaceport|Level:|Partner since/);
    expect(screen.getByText('Ariana')).toBeInTheDocument();
  });

  it('a review tag outside the closed set is dropped, not printed', async () => {
    const { container } = await renderStore(
      storePageFixture({
        testimonials: [
          {
            name: 'Salma',
            rating: 3,
            tags: ['great_value'],
            comment: null,
            createdAt: '2026-11-01T00:00:00Z',
          },
        ],
      }),
    );
    expect(text(container)).not.toContain('great_value');
    expect(screen.getByText('Salma')).toBeInTheDocument();
  });
});

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  const STATES: Array<[string, PublicMerchantProfile]> = [
    ['full', storePageFixture()],
    ['under the floor', storePageFixture({ customersServed: null, peopleHelped: null })],
    ['not trading', storePageFixture({ trading: false, liveOffers: 0, rating: null, city: null })],
    ['new', newStoreFixture()],
  ];

  it.each(STATES)('%s: every string resolves, no raw key, no broken value', async (_l, store) => {
    const { container } = await renderStore(store, locale);
    expect(text(container)).not.toMatch(
      /storePage\.|dashboard\.|merchantSignup\.|undefined|NaN|null/,
    );
  });

  it('the formula is the locale’s own', async () => {
    await renderStore(storePageFixture(), locale);
    expect(screen.getByText(MESSAGES[locale].storePage.peopleFormula)).toBeInTheDocument();
  });
});
