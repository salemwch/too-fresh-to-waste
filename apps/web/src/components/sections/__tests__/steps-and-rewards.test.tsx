/**
 * The homepage's "three steps" tickets, the season jar under them, and the
 * store buttons, rendered from the real locale files in en / fr / ar.
 *
 * The jar is driven through every state its query can be in, because each one
 * changes what the section claims: a live season, a met goal, no season, a
 * request still loading or failed. Only a live season may show a figure.
 */
import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import fr from '../../../messages/fr.json';
import type { PublicSeason } from '@/types/public';
import Rewards from '../Rewards';
import Section4 from '../Section4';
import { StoreButtons } from '../StoreButtons';

import type { ReactElement } from 'react';

const seasonQuery = jest.fn();

jest.mock('@/hooks/use-public', () => ({
  usePublicSeason: () => seasonQuery(),
}));

/** Both stores live, each at its own address, so a swapped platform shows. */
jest.mock('@/lib/app-store-links', () => ({
  getStoreUrl: (platform: string) => `https://stores.example/${platform}`,
  getPrimaryStoreUrl: () => 'https://stores.example/android',
}));

const MESSAGES = { en, fr, ar } as const;
const LOCALES = ['en', 'fr', 'ar'] as const;
type Locale = (typeof LOCALES)[number];

const renderIn = (locale: Locale, ui: ReactElement) =>
  render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {ui}
    </NextIntlClientProvider>,
  );

const LIVE: PublicSeason = {
  target: 30000,
  rescued: 18300,
  endsAt: '2027-04-01T00:00:00.000Z',
  goalMet: false,
};

/** How far the jar's bags sit below the gold line, in viewBox units. */
const dropOf = (container: HTMLElement): number => {
  const fill = container.querySelector<SVGGElement>('[data-jar-fill]');
  const match = /translateY\(([-\d.]+)px\)/.exec(fill?.style.transform ?? '');
  if (!match) throw new Error('jar fill has no translate');
  return Number(match[1]);
};

/** The jar's travel from floor to gold line (InkJar EMPTY_Y - FULL_Y). */
const TRAVEL = 250;

afterEach(() => seasonQuery.mockReset());

describe.each(LOCALES)('Section 4 tickets (%s)', locale => {
  const s4 = MESSAGES[locale].section4;

  it('lists the three steps in order, one ticket each', () => {
    renderIn(locale, <Section4 />);
    const list = screen.getByRole('list');
    const tickets = within(list).getAllByRole('listitem');

    expect(list.tagName).toBe('OL');
    expect(tickets).toHaveLength(3);
    tickets.forEach((ticket, i) => {
      const step = s4.slides[`step${i + 1}` as 'step1' | 'step2' | 'step3'];
      expect(within(ticket).getByRole('heading', { level: 3 })).toHaveTextContent(step.title);
      expect(ticket).toHaveTextContent(step.description);
      expect(ticket).toHaveTextContent(step.meta);
    });
  });

  it('writes a word where a checkmark would go, as decoration', () => {
    renderIn(locale, <Section4 />);
    const tickets = within(screen.getByRole('list')).getAllByRole('listitem');

    tickets.forEach((ticket, i) => {
      const note = s4.slides[`step${i + 1}` as 'step1' | 'step2' | 'step3'].note;
      const written = within(ticket).getByText(note);
      expect(written).toHaveAttribute('aria-hidden', 'true');
    });
    // No checkmark survived from the concept.
    expect(document.querySelector('[class*="check"]')).toBeNull();
  });

  it('shows the shop’s code being typed in, on the pickup ticket only', () => {
    // The customer does not show a code: the shop gives it and the customer
    // enters it in the app (ConfirmPickupSection). The ticket draws the field.
    renderIn(locale, <Section4 />);
    const tickets = within(screen.getByRole('list')).getAllByRole('listitem');
    const boxes = (el: HTMLElement) => el.querySelectorAll('[data-code-digit]');

    expect(boxes(tickets[0] as HTMLElement)).toHaveLength(0);
    expect(boxes(tickets[1] as HTMLElement)).toHaveLength(0);
    // Four digits, the shape the backend issues (generatePickupCode).
    const digits = Array.from(boxes(tickets[2] as HTMLElement), el => el.textContent);
    expect(digits).toHaveLength(4);
    digits.forEach(digit => expect(digit).toMatch(/^[0-9]$/));
    expect(tickets[2]).toHaveTextContent(s4.slides.step3.codeNote);
  });

  it('tells the truth about the pickup code and the order options in every locale', () => {
    // The customer never shows a code: the shop gives it and the customer
    // enters it (ConsumerPickupDetailsDto carries none). The same claim is made
    // in three places, and every one must hold.
    const m = MESSAGES[locale];
    const showWords = /montr|présent|show|present|أظهر|اعرض/i;
    [
      s4.slides.step3.description,
      s4.slides.step3.codeNote,
      m.consumer.howItWorks.steps[2]?.body ?? '',
      m.marketplaceBag.faqs[1]?.answer ?? '',
    ].forEach(text => expect(text).not.toMatch(showWords));

    // Reserving offers delivery, and online payment is off in production
    // (GET /config/features: onlinePayment false), so no "pay online".
    expect(s4.slides.step2.meta).toMatch(/livraison|delivery|توصيل/i);
    expect(s4.slides.step2.description).not.toMatch(/en ligne|online|الإنترنت/i);
  });

  it('is a plain section now: nothing pinned, no progress rail, no sideways track', () => {
    const { container } = renderIn(locale, <Section4 />);

    expect(
      container.querySelector('[class*="track"], [class*="progress"], [class*="pinned"]'),
    ).toBeNull();
    // The circle on "TROIS" waits for this, and jsdom (no observer) sets it at once.
    const heading = screen.getByRole('heading', { level: 2 });
    expect(heading.querySelector('[data-mark="circle"]')).not.toBeNull();
    expect(heading.closest('[data-revealed="true"]')).not.toBeNull();
  });
});

describe.each(LOCALES)('Rewards jar (%s)', locale => {
  const r = MESSAGES[locale].rewards;
  // The matcher collapses every space to a plain one, French's narrow no-break
  // space included, so the expected figure is collapsed the same way.
  const num = (n: number) => new Intl.NumberFormat(locale).format(n).replace(/\s/g, ' ');

  it('fills the jar to the live season and says how far it has come', () => {
    seasonQuery.mockReturnValue({ data: LIVE });
    const { container } = renderIn(locale, <Rewards />);

    expect(dropOf(container)).toBeCloseTo(TRAVEL * (1 - 18300 / 30000), 5);
    const caption = container.querySelector('figcaption');
    expect(caption).toHaveTextContent(num(18300));
    // Screen readers get the whole sentence, target included.
    expect(
      within(caption as HTMLElement).getByText(/./, { selector: '.sr-only' }),
    ).toHaveTextContent(num(30000));
  });

  it('labels the gold line while there is room, and steps the label aside once the bags reach it', () => {
    // The label sits in the band between the line and the bags (InkJar), which
    // the top rows fill from about 85%.
    const arrowLabel = (c: HTMLElement) =>
      Array.from(c.querySelectorAll('span')).filter(el => el.textContent?.startsWith('↑'));

    seasonQuery.mockReturnValue({ data: { ...LIVE, rescued: 25000 } });
    const roomy = renderIn(locale, <Rewards />);
    expect(arrowLabel(roomy.container)).toHaveLength(1);
    roomy.unmount();

    seasonQuery.mockReturnValue({ data: { ...LIVE, rescued: 27000 } });
    const full = renderIn(locale, <Rewards />);
    expect(arrowLabel(full.container)).toHaveLength(0);
  });

  it('says the prize is unlocked once the goal is met, with the jar full and no fuller', () => {
    seasonQuery.mockReturnValue({ data: { ...LIVE, rescued: 31250, goalMet: true } });
    const { container } = renderIn(locale, <Rewards />);

    expect(dropOf(container)).toBe(0);
    expect(container.querySelector('figcaption')).toHaveTextContent(r.jar.goalMet);
  });

  it.each([
    ['between seasons', { data: null }],
    ['while loading', { data: undefined, isLoading: true }],
    ['when the request failed', { data: undefined, isError: true }],
  ])('draws the jar empty with its rule and no figure %s', (_state, query) => {
    seasonQuery.mockReturnValue(query);
    const { container } = renderIn(locale, <Rewards />);

    expect(dropOf(container)).toBe(TRAVEL);
    expect(container.querySelector('figcaption')?.textContent).toBe('');
    // The rule itself is still true, so the gold line keeps its label.
    expect(container).toHaveTextContent(num(30000));
  });

  it('underlines the promise in the heading and keeps every note out of the accessibility tree', () => {
    seasonQuery.mockReturnValue({ data: LIVE });
    const { container } = renderIn(locale, <Rewards />);

    const heading = screen.getByRole('heading', { level: 2 });
    expect(heading.querySelectorAll('[data-mark="underline"]')).toHaveLength(1);
    [r.points.note, r.families.note, r.prize.note].forEach(note => {
      screen.getAllByText(note).forEach(el => {
        expect(el.closest('[aria-hidden="true"]')).not.toBeNull();
      });
    });
    // The arrows point at the jar from lg only; below it they would point at nothing.
    container.querySelectorAll('[data-mark="note"]').forEach(note => {
      expect(note).toHaveClass('hidden', 'lg:flex');
    });
  });

  it('writes every plain note at the annotation role size: smaller on phones (DESIGN.md §3.4)', () => {
    seasonQuery.mockReturnValue({ data: LIVE });
    renderIn(locale, <Rewards />);

    [r.points.note, r.families.note, r.prize.note].forEach(note => {
      // The plain span shown below lg (the HandNote twin is covered by handdrawn.test).
      const plain = screen
        .getAllByText(note)
        .filter(el => el.tagName === 'SPAN' && !el.closest('[data-mark="note"]'));
      expect(plain.length).toBeGreaterThan(0);
      for (const el of plain) {
        // One class per assertion, so dropping any single step fails.
        expect(el).toHaveClass('text-xl');
        expect(el).toHaveClass('sm:text-2xl');
        expect(el).not.toHaveClass('text-2xl');
      }
    });
  });

  it('names all five prizes as a list, in the reader’s language', () => {
    seasonQuery.mockReturnValue({ data: LIVE });
    renderIn(locale, <Rewards />);

    const prizes = screen.getByRole('list', { name: r.prizes.label });
    expect(
      within(prizes)
        .getAllByRole('listitem')
        .map(li => li.textContent),
    ).toEqual([r.prizes.hotel, r.prizes.scooter, r.prizes.gym, r.prizes.phone, r.prizes.clothes]);
  });
});

describe.each(LOCALES)('StoreButtons (%s)', locale => {
  const labels = MESSAGES[locale].section2.downloadButtons;

  it('offers both stores, each named in the reader’s language', () => {
    renderIn(locale, <StoreButtons />);

    const names = [
      `${labels.appStore.prefix} ${labels.appStore.name}`,
      `${labels.playStore.prefix} ${labels.playStore.name}`,
    ];
    names.forEach(name => {
      // A link once the store is live, a button that opens the launch modal before.
      const control = screen.queryByRole('link', { name }) ?? screen.getByRole('button', { name });
      expect(control).toBeInTheDocument();
    });
  });

  it('sends each button to its own store', () => {
    renderIn(locale, <StoreButtons />);

    expect(
      screen.getByRole('link', { name: `${labels.appStore.prefix} ${labels.appStore.name}` }),
    ).toHaveAttribute('href', 'https://stores.example/ios');
    expect(
      screen.getByRole('link', { name: `${labels.playStore.prefix} ${labels.playStore.name}` }),
    ).toHaveAttribute('href', 'https://stores.example/android');
  });
});
