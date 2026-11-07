/**
 * The Heroes Wall page body, rendered from the real locale files in en / fr /
 * ar against every state its two queries can be in. What is pinned: the four
 * tabs show what they say, the
 * city row never empties the wall, each of loading / empty / error has its
 * own state, the cards carry their figures, and no copy is missing anywhere.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../../../messages/ar.json';
import en from '../../../../../messages/en.json';
import fr from '../../../../../messages/fr.json';
import type { PublicHero, PublicHeroWall, PublicImpact } from '@/types/public';

import HeroesWallClient from '../_components/HeroesWallClient';
import { formatImpact } from '@/lib/format';

const heroesQuery = jest.fn();
const impactQuery = jest.fn();
const refetch = jest.fn();

jest.mock('@/hooks/use-public', () => ({
  usePublicHeroes: () => heroesQuery(),
  usePublicImpact: () => impactQuery(),
}));

const PHOTO = 'https://abcd.supabase.co/storage/v1/object/public/avatars/';

const hero = (
  over: Partial<PublicHero> & Pick<PublicHero, 'rank' | 'displayName'>,
): PublicHero => ({
  photoUrl: null,
  city: 'Sousse',
  bagsSaved: 10,
  carbonAvoidedKg: 41,
  heroSince: '2026-09-01',
  ...over,
});

const HEROES: PublicHero[] = [
  hero({ rank: 1, displayName: 'Yassine B.', bagsSaved: 48, carbonAvoidedKg: 192 }),
  hero({ rank: 2, displayName: 'Salma K.', photoUrl: `${PHOTO}s.jpg`, city: 'Monastir' }),
  hero({ rank: 3, displayName: 'Omar M.', city: 'Nabeul', heroSince: '2026-10-12' }),
  hero({ rank: 4, displayName: 'Aya S.', heroSince: '2026-10-14' }),
  hero({ rank: 5, displayName: 'Sami', city: null }),
];

const IMPACT: PublicImpact = {
  bagsRescued: 12843,
  mealsRescued: 32172,
  partners: 86,
  carbonAvoidedKg: 48512,
  people: 8429,
  citiesLive: 3,
  peopleWaiting: 1200,
  generatedAt: '2026-10-15T00:00:00.000Z',
};

const LOCALES = [
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const;

type Messages = typeof en;
type Status = 'pending' | 'error' | 'success';

function setQueries({
  wall,
  status = 'success',
  impactStatus = 'success',
}: {
  wall?: PublicHeroWall;
  status?: Status;
  impactStatus?: Status;
}) {
  heroesQuery.mockReturnValue({ data: status === 'success' ? wall : undefined, status, refetch });
  impactQuery.mockReturnValue({
    data: impactStatus === 'success' ? IMPACT : undefined,
    status: impactStatus,
  });
}

const page = (locale: string, messages: Record<string, unknown>) => (
  <NextIntlClientProvider locale={locale} messages={messages} timeZone='Africa/Tunis'>
    <HeroesWallClient />
  </NextIntlClientProvider>
);

const renderIn = (locale: string, messages: Record<string, unknown>) =>
  render(page(locale, messages));

const wallCards = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('#wall ul > li'));

const wallNames = (container: HTMLElement) =>
  wallCards(container).map(li => li.querySelector('h3')?.textContent);

beforeEach(() => {
  jest.clearAllMocks();
});

describe.each(LOCALES)('Heroes Wall (%s)', (locale, messages) => {
  const t = (messages as Messages).heroesWall;

  it('leaves no key unresolved anywhere on the page, in any state', () => {
    for (const state of [
      { wall: { heroes: HEROES, total: HEROES.length } },
      { wall: { heroes: [], total: 0 } },
      { status: 'pending' as const, impactStatus: 'pending' as const },
      { status: 'error' as const, impactStatus: 'error' as const },
    ]) {
      setQueries(state);
      const { container, unmount } = renderIn(locale, messages);
      expect(container.textContent).not.toMatch(/heroesWall\./);
      unmount();
    }
  });

  it('opens with one h1, keeps a heading for the wall, and ranks everyone on it', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 2, name: t.wall.title })).toBeInTheDocument();
    expect(wallNames(container)).toEqual(HEROES.map(h => h.displayName));
  });

  it('shows the community totals with their labels', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    renderIn(locale, messages);

    const totals = screen.getByLabelText(t.hero.statsLabel);
    expect(within(totals).getByText(t.hero.stats.bags)).toBeInTheDocument();
    expect(within(totals).getByText(t.hero.stats.people)).toBeInTheDocument();
    expect(totals.textContent).toMatch(/48[\s,.  ]?512/);
  });

  it('gives each card its rank, city and both figures', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);
    const yassine = wallCards(container)[0] as HTMLElement;

    expect(yassine.querySelector('.sr-only')?.textContent).toMatch(/1/);
    expect(yassine.textContent).toContain('Sousse');
    expect(within(yassine).getByText('48')).toBeInTheDocument();
    expect(yassine.textContent).toMatch(/192/);
    expect(yassine.textContent).toContain(t.card.carbonLabel);
  });

  it('shows CO2 on a card to one decimal, as the admin card does, never rounded up', () => {
    // 3 bags: bagImpact gives 15.8 kg, which the wall once showed as 16.
    const three = hero({ rank: 1, displayName: 'Yassine B.', bagsSaved: 3, carbonAvoidedKg: 15.8 });
    setQueries({ wall: { heroes: [three], total: 1 } });
    const { container } = renderIn(locale, messages);
    const card = wallCards(container)[0] as HTMLElement;

    expect(card.textContent).toContain(formatImpact(locale, 'co2Kg', 15.8));
    expect(card.textContent).not.toContain(formatImpact(locale, 'co2Kg', 16));
  });

  it('colours the badges gold and teal in turn, each with its readable ink', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);
    // The badge is the element that carries the spoken rank.
    const badges = wallCards(container).map(li => li.querySelector('.sr-only')?.parentElement);

    expect(badges[0]).toHaveClass('bg-secondary', 'text-primary-900');
    expect(badges[1]).toHaveClass('bg-primary-500', 'text-white');
    expect(badges[2]).toHaveClass('bg-secondary');
  });

  it('shows the photo only where there is one, and the initial everywhere else', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);
    const [yassine, salma] = wallCards(container);

    expect(salma?.querySelector('img')).toHaveAttribute('alt', '');
    expect(yassine?.querySelector('img')).toBeNull();
    expect(yassine?.textContent).toContain('Y');
  });

  it('isolates every name, so a Latin name keeps its full stop on an Arabic page', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);
    wallCards(container).forEach(card => {
      expect(card.querySelector('h3 > bdi')).not.toBeNull();
    });
  });

  it('offers the four tabs in the mockup order, "All" chosen', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    renderIn(locale, messages);
    const tabs = within(screen.getByRole('group', { name: t.wall.tabsLabel })).getAllByRole(
      'radio',
    );

    expect(tabs.map(r => (r as HTMLInputElement).value)).toEqual(['all', 'top', 'newest', 'city']);
    expect(screen.getByRole('radio', { name: t.wall.views.all })).toBeChecked();
  });

  it('reorders by newest, and back to everyone by rank', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);

    fireEvent.click(screen.getByRole('radio', { name: t.wall.views.newest }));
    expect(wallNames(container)).toEqual(['Aya S.', 'Omar M.', 'Yassine B.', 'Salma K.', 'Sami']);

    fireEvent.click(screen.getByRole('radio', { name: t.wall.views.all }));
    expect(wallNames(container)).toEqual(HEROES.map(h => h.displayName));
  });

  it('limits "Top contributors" to the top ten', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      hero({ rank: i + 1, displayName: `Hero ${i + 1}` }),
    );
    setQueries({ wall: { heroes: many, total: many.length } });
    const { container } = renderIn(locale, messages);

    fireEvent.click(screen.getByRole('radio', { name: t.wall.views.top }));
    expect(wallCards(container)).toHaveLength(10);
    expect(wallNames(container)).not.toContain('Hero 11');
  });

  it('"By city" opens a city row on the busiest city, listing only cities someone is in', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);
    expect(screen.queryByRole('group', { name: t.wall.cityLabel })).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: t.wall.views.city }));
    const row = screen.getByRole('group', { name: t.wall.cityLabel });
    const options = within(row)
      .getAllByRole('radio')
      .map(r => (r as HTMLInputElement).value);
    // Busiest first; Sami has no city, so there is no option for him.
    expect(options).toEqual(['Sousse', 'Monastir', 'Nabeul']);
    expect(wallNames(container)).toEqual(['Yassine B.', 'Aya S.']);

    fireEvent.click(within(row).getByRole('radio', { name: /Nabeul/ }));
    expect(wallNames(container)).toEqual(['Omar M.']);
  });

  it('hides "By city" when nobody has a known city', () => {
    const cityless = HEROES.map(h => ({ ...h, city: null }));
    setQueries({ wall: { heroes: cityless, total: cityless.length } });
    renderIn(locale, messages);
    expect(screen.queryByRole('radio', { name: t.wall.views.city })).toBeNull();
  });

  it('falls back to the busiest city when a refetch drops the one chosen', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container, rerender } = renderIn(locale, messages);
    fireEvent.click(screen.getByRole('radio', { name: t.wall.views.city }));
    fireEvent.click(screen.getByRole('radio', { name: /Monastir/ }));
    expect(wallNames(container)).toEqual(['Salma K.']);

    const withoutSalma = HEROES.filter(h => h.city !== 'Monastir');
    setQueries({ wall: { heroes: withoutSalma, total: withoutSalma.length } });
    rerender(page(locale, messages));
    expect(wallNames(container)).toEqual(['Yassine B.', 'Aya S.']);
  });

  it('switches the city row for a select once there are too many to scan', () => {
    const many = Array.from({ length: 9 }, (_, i) =>
      hero({ rank: i + 1, displayName: `Hero ${i + 1}`, city: `City ${i + 1}` }),
    );
    setQueries({ wall: { heroes: many, total: many.length } });
    const { container } = renderIn(locale, messages);
    fireEvent.click(screen.getByRole('radio', { name: t.wall.views.city }));

    const select = screen.getByRole('combobox');
    expect(within(select).getAllByRole('option')).toHaveLength(9);
    fireEvent.change(select, { target: { value: 'City 4' } });
    expect(wallNames(container)).toEqual(['Hero 4']);
  });

  it('says everyone chose to be there, and when the list is only the top of a longer one', () => {
    setQueries({ wall: { heroes: HEROES, total: 134 } });
    renderIn(locale, messages);
    expect(document.body.textContent).toContain(t.wall.consent);
    expect(document.body.textContent).toMatch(/134/);
  });

  it('loading: a skeleton wall marked busy, no cards and no tabs yet', () => {
    setQueries({ status: 'pending', impactStatus: 'pending' });
    const { container } = renderIn(locale, messages);

    expect(container.querySelector('#wall ul[aria-busy="true"]')?.children).toHaveLength(8);
    expect(container.querySelectorAll('#wall h3')).toHaveLength(0);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
  });

  it('error: says what happened and retries on request, with the rest of the page intact', () => {
    setQueries({ status: 'error', impactStatus: 'error' });
    const { container } = renderIn(locale, messages);

    expect(screen.getByRole('heading', { name: t.wall.error.title })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t.wall.error.retry }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(container.querySelector('#join-the-wall')).not.toBeNull();
    // Totals that failed are left out rather than shown as an error.
    expect(screen.queryByLabelText(t.hero.statsLabel)).toBeNull();
  });

  it('keeps the loaded wall when a later refetch fails, rather than showing an error', () => {
    // TanStack Query v5 keeps `data` on a failed refetch and reports status 'error'.
    heroesQuery.mockReturnValue({
      data: { heroes: HEROES, total: HEROES.length },
      status: 'error',
      refetch,
    });
    impactQuery.mockReturnValue({ data: IMPACT, status: 'error' });
    const { container } = renderIn(locale, messages);

    expect(wallNames(container)).toEqual(HEROES.map(h => h.displayName));
    expect(screen.queryByRole('heading', { name: t.wall.error.title })).toBeNull();
    expect(screen.getByLabelText(t.hero.statsLabel)).toBeInTheDocument();
  });

  it('falls back to the initial when a photo fails to load', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);
    const salma = wallCards(container)[1] as HTMLElement;
    const img = salma.querySelector('img') as HTMLImageElement;

    fireEvent.error(img);
    expect(salma.querySelector('img')).toBeNull();
    expect(salma.textContent).toContain('S');
  });

  it('nothing yet: an invitation that links to how to join', () => {
    setQueries({ wall: { heroes: [], total: 0 } });
    const { container } = renderIn(locale, messages);

    expect(screen.getByRole('heading', { name: t.wall.empty.title })).toBeInTheDocument();
    const wall = container.querySelector('#wall') as HTMLElement;
    expect(within(wall).getByRole('link', { name: t.wall.empty.cta })).toHaveAttribute(
      'href',
      '#join-the-wall',
    );
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
  });

  it('explains joining in the real order, with the app download as its CTA', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);
    const join = container.querySelector('#join-the-wall') as HTMLElement;
    const steps = Array.from(join.querySelectorAll('ol > li h3')).map(h => h.textContent);

    expect(steps).toEqual([
      t.join.steps.rescue.title,
      t.join.steps.switchOn.title,
      t.join.steps.photo.title,
    ]);
    expect(within(join).getByText(t.join.cta)).toBeInTheDocument();
  });

  it('signs off under the download button: the slogan as readable text, its last line on the gold marker', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);
    const band = container.querySelector('#join-the-wall') as HTMLElement;
    const cta = within(band).getByText(t.join.cta);
    const slogan = within(band).getByText(t.band.line1, { exact: false });
    // The slogan follows the CTA in reading order.
    expect(cta.compareDocumentPosition(slogan) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    for (const line of [t.band.line1, t.band.line2, t.band.line3]) {
      expect(band.textContent).toContain(line);
    }
    const highlight = band.querySelector('[data-mark="highlight"]');
    expect(highlight).toHaveClass('text-secondary');
    expect(highlight?.parentElement?.textContent).toBe(t.band.line3);
  });

  it('draws exactly the marks the mockup asks for, all decoration (DESIGN.md §19-E36)', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);
    const marks = Array.from(container.querySelectorAll('[data-mark]'));
    const count = (kind: string) => marks.filter(m => m.getAttribute('data-mark') === kind).length;

    // Hero: eyebrow underline, heart. Wall: thanks underline + heart. Join:
    // heading underline and its full-stop dot (§13.14 ink palette), then the
    // slogan's highlight, ticks and globe.
    expect(count('underline')).toBe(3);
    expect(count('underline-dot')).toBe(1);
    expect(count('heart')).toBe(2);
    expect(count('spark')).toBe(1);
    expect(count('highlight')).toBe(1);
    expect(count('globe')).toBe(1);
    // Nothing else: a new kind of mark has to be added here on purpose.
    expect(marks).toHaveLength(9);
    expect(container.querySelector('main section:nth-of-type(4)')).toBeNull();
    marks.forEach(mark => {
      expect(
        mark.getAttribute('aria-hidden') === 'true' || mark.closest('[aria-hidden="true"]'),
      ).toBeTruthy();
    });
  });

  it('puts every scroll-drawn mark inside an element its scroll reveal marks as revealed', () => {
    setQueries({ wall: { heroes: HEROES, total: HEROES.length } });
    const { container } = renderIn(locale, messages);
    const onReveal = Array.from(container.querySelectorAll('.hd-play-reveal'));

    // Without a [data-revealed] ancestor a reveal mark never paints (globals.css).
    expect(onReveal.length).toBeGreaterThanOrEqual(4);
    onReveal.forEach(mark => {
      expect(mark.closest('[data-revealed="true"]')).not.toBeNull();
    });
  });
});
