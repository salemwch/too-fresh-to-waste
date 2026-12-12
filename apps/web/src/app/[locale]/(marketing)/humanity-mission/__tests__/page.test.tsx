/**
 * The Humanity Mission page as the owner approved it (2026-12-11), rendered
 * from the real messages in en, fr and ar: the founder's letter as the h1 and
 * its text, the five goals in sequence order with their live figures, the
 * thank-you card, and the corrected partners copy. The goals come from
 * `GET /donations/stats`; when it cannot be read the page still renders, with
 * the goals named and no amount anywhere.
 */
import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { DonationGoalCategory } from '@foodwaste/shared';

import { DONATION_GOALS_REVALIDATE_SECONDS, fetchDonationGoals } from '@/lib/public-api';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { donationGoalsFixture } from '@/test-support/donation-goals-fixtures';

import * as Sentry from '@sentry/nextjs';

import {
  GOAL_DRAWING,
  GOAL_ORDER,
  MIN_VISIBLE_BAR_PERCENT,
  barWidthPercent,
} from '../_components/goals-model';
import * as pageModule from '../page';
import HumanityMissionPage, { generateMetadata } from '../page';

import type { ComponentProps } from 'react';

jest.mock('next-intl/server', () => {
  const intl = jest.requireActual<typeof import('next-intl')>('next-intl');
  const all = {
    en: jest.requireActual<object>('@/messages/en.json'),
    fr: jest.requireActual<object>('@/messages/fr.json'),
    ar: jest.requireActual<object>('@/messages/ar.json'),
  };
  return {
    setRequestLocale: jest.fn(),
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
jest.mock('@/lib/public-api', () => ({
  ...jest.requireActual<object>('@/lib/public-api'),
  fetchDonationGoals: jest.fn(),
}));
jest.mock('@/components/layout', () => ({ Header: () => null }));
jest.mock('@/components/i18n/ClientMessages', () => ({
  ClientMessages: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@sentry/nextjs', () => ({ captureException: jest.fn() }));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const MESSAGES = { en, fr, ar } as const;
type TestLocale = keyof typeof MESSAGES;
const LOCALES = Object.keys(MESSAGES) as TestLocale[];

const fetchGoals = jest.mocked(fetchDonationGoals);

async function renderPage(locale: TestLocale) {
  const element = await HumanityMissionPage({ params: Promise.resolve({ locale }) });
  return render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {element}
    </NextIntlClientProvider>,
  );
}

const cardsOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('[data-goal-card]'));

beforeEach(() => {
  fetchGoals.mockReset();
  jest.mocked(Sentry.captureException).mockReset();
});

describe('the five goals, with live data', () => {
  beforeEach(() => fetchGoals.mockResolvedValue(donationGoalsFixture()));

  it('holds the page cache to the goals read time', () => {
    expect(pageModule.revalidate).toBe(DONATION_GOALS_REVALIDATE_SECONDS);
  });

  it.each(LOCALES)('%s: five cards in sequence order, each drawn as its goal', async locale => {
    const { container } = await renderPage(locale);
    const cards = cardsOf(container);

    expect(cards.map(card => card.dataset.goalCard)).toEqual(GOAL_ORDER);
    expect(GOAL_ORDER).toEqual([
      DonationGoalCategory.TSHIRTS,
      DonationGoalCategory.PANTS,
      DonationGoalCategory.SHOES,
      DonationGoalCategory.CHILDREN_STUDIES,
      DonationGoalCategory.MEDICINE,
    ]);
    cards.forEach(card => {
      const drawing = card.querySelector('svg[data-mark="goal"]');
      expect(drawing).toHaveAttribute(
        'data-goal',
        GOAL_DRAWING[card.dataset.goalCard as DonationGoalCategory],
      );
      expect(drawing).toHaveAttribute('aria-hidden', 'true');
    });
    expect(container.querySelector('[data-goals-unavailable]')).toBeNull();
  });

  it.each([
    [
      'en',
      [
        '300 new T-shirts for children',
        '300 pairs of pants',
        '200 pairs of shoes',
        'School costs for 150 children',
        '500 medicines',
      ],
    ],
    [
      'fr',
      [
        '300 t-shirts neufs pour enfants',
        '300 pantalons',
        '200 paires de chaussures',
        'Frais scolaires pour 150 enfants',
        '500 médicaments',
      ],
    ],
    [
      'ar',
      [
        '300 قميص جديد للأطفال',
        '300 سروال',
        '200 زوج أحذية',
        'مصاريف الدراسة لـ150 طفلًا',
        '500 دواء',
      ],
    ],
  ] as const)('%s: titles take their counts from the live data', async (locale, titles) => {
    const { container } = await renderPage(locale);
    const headings = cardsOf(container).map(card =>
      within(card).getByRole('heading', { level: 3 }),
    );

    expect(headings.map(h => h.textContent)).toEqual(titles);
  });

  it('a count the admin changes reaches the title: nothing is hardcoded', async () => {
    const goals = donationGoalsFixture();
    goals[0] = { ...goals[0]!, targetCount: 120, itemPrice: 12, targetAmount: 1440 };
    fetchGoals.mockResolvedValue(goals);

    const { container } = await renderPage('en');
    const tshirts = cardsOf(container)[0]!;

    expect(within(tshirts).getByRole('heading')).toHaveTextContent('120 new T-shirts for children');
    expect(tshirts).toHaveTextContent('12 DT each');
    expect(tshirts).toHaveTextContent('1.16 DT of 1,440 DT');
  });

  it.each([
    ['en', '1.16 DT of 3,000 DT', '0 of 300', '10 DT each'],
    ['fr', '1,16 DT sur 3 000 DT', '0 sur 300', "10 DT l'unité"],
    ['ar', '1.16 د.ت من 3,000 د.ت', '0 من 300', '10 د.ت للوحدة'],
  ] as const)('%s: amounts, items and price in the locale', async (locale, raised, items, each) => {
    const { container } = await renderPage(locale);
    const tshirts = cardsOf(container)[0]!;
    const text = (tshirts.textContent ?? '').replace(/\s/g, ' ');

    expect(text).toContain(raised.replace(/\s/g, ' '));
    expect(text).toContain(items);
    expect(text).toContain(each);
    const bar = within(tshirts).getByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '1.16');
    expect(bar).toHaveAttribute('aria-valuemax', '3000');
    expect((bar.getAttribute('aria-valuetext') ?? '').replace(/\s/g, ' ')).toBe(
      raised.replace(/\s/g, ' '),
    );
  });

  it('a goal with a little money shows a sliver; an empty one shows none', async () => {
    const { container } = await renderPage('en');
    const [tshirts, pants] = cardsOf(container);
    const fill = (card: HTMLElement) =>
      (card.querySelector('[data-bar-fill]') as HTMLElement).style.width;

    // 1.16 of 3,000 is 0.04%: drawn at the minimum, so it is seen.
    expect(fill(tshirts!)).toBe(`${MIN_VISIBLE_BAR_PERCENT}%`);
    expect(fill(pants!)).toBe('0%');
  });
});

describe('barWidthPercent', () => {
  it.each([
    [0, 0],
    [-3, 0],
    [Number.NaN, 0],
    [0.01, MIN_VISIBLE_BAR_PERCENT],
    [1.49, MIN_VISIBLE_BAR_PERCENT],
    [1.5, 1.5],
    [1.51, 1.51],
    [42.5, 42.5],
    [100, 100],
    [130, 100],
  ])('%p%% draws %p%%', (percent, width) => {
    expect(barWidthPercent(percent)).toBe(width);
  });
});

describe('when the goals cannot be read', () => {
  it.each(LOCALES)(
    '%s: the goals are named, with no amount and a line saying why',
    async locale => {
      fetchGoals.mockRejectedValue(new Error('GET /donations/stats: 503'));
      const { container } = await renderPage(locale);
      const t = MESSAGES[locale].humanityMission.goals;

      const cards = cardsOf(container);
      expect(cards.map(card => card.dataset.goalCard)).toEqual(GOAL_ORDER);
      cards.forEach(card => {
        const category = card.dataset.goalCard as DonationGoalCategory;
        expect(within(card).getByRole('heading')).toHaveTextContent(t.items[category].name);
      });
      expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(0);
      expect(container.querySelector('[data-goals-unavailable]')).toHaveTextContent(t.unavailable);
      // No zero standing in for a figure nobody read, and no technical text.
      cards.forEach(card => expect(card.textContent).not.toMatch(/\d/));
      const goals = container.querySelector('#humanity-goals')!.closest('section')!;
      expect(goals.textContent).not.toMatch(/503|error/i);
      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    },
  );

  it('no pool yet: the same, without reporting a failure', async () => {
    fetchGoals.mockResolvedValue([]);
    const { container } = await renderPage('en');

    expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(0);
    expect(container.querySelector('[data-goals-unavailable]')).not.toBeNull();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('one goal missing from the answer: only that card loses its figures', async () => {
    fetchGoals.mockResolvedValue(
      donationGoalsFixture().filter(g => g.category !== DonationGoalCategory.SHOES),
    );
    const { container } = await renderPage('en');
    const cards = cardsOf(container);

    expect(cards).toHaveLength(5);
    expect(within(cards[2]!).queryByRole('progressbar')).toBeNull();
    expect(within(cards[2]!).getByRole('heading')).toHaveTextContent('Pairs of shoes');
    expect(within(cards[3]!).getByRole('progressbar')).toBeInTheDocument();
    expect(container.querySelector('[data-goals-unavailable]')).not.toBeNull();
  });
});

describe('the letter and the thank-you', () => {
  beforeEach(() => fetchGoals.mockResolvedValue(donationGoalsFixture()));

  it.each([
    ['en', 'Why we give part of every order', 'Salem', 'Founder, Too Fresh To Waste'],
    [
      'fr',
      'Pourquoi nous donnons une part de chaque commande',
      'Salem',
      'Fondateur, Too Fresh To Waste',
    ],
    ['ar', 'لماذا نعطي جزءًا من كل طلب', 'سالم', 'المؤسس، Too Fresh To Waste'],
  ] as const)(
    '%s: the h1 is the letter heading, signed by the founder',
    async (locale, h1, name, role) => {
      const { container } = await renderPage(locale);

      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(h1);
      const letter = container.querySelector('[data-letter]')!;
      // Seven paragraphs, the last emphasised, then the signature and the role.
      const lines = Array.from(letter.querySelectorAll('p'));
      expect(lines).toHaveLength(9);
      expect(lines[6]).toHaveClass('font-heading', 'font-bold');
      expect(lines[7]).toHaveTextContent(name);
      expect(lines[7]).toHaveClass('font-annotation');
      expect(lines[8]).toHaveTextContent(role);
    },
  );

  it('ar: the brand stays one isolated left-to-right run in the letter and the message', async () => {
    const { container } = await renderPage('ar');
    const brands = (root: Element) =>
      Array.from(root.querySelectorAll('bdi')).map(b => b.textContent);

    expect(brands(container.querySelector('[data-letter]')!)).toEqual([
      'Too Fresh To Waste',
      'Too Fresh To Waste',
    ]);
    expect(brands(container.querySelector('[data-thanks]')!)).toEqual(['Too Fresh To Waste']);
  });

  it.each(LOCALES)(
    '%s: the thank-you is in the hand face, signed off with the heart',
    async locale => {
      const { container } = await renderPage(locale);
      const message = container.querySelector('[data-thanks]')!;

      expect(message).toHaveClass('font-annotation');
      expect(message.textContent).toBe(
        MESSAGES[locale].humanityMission.thanks.message.replace(/<\/?brand>/g, ''),
      );
      expect(message.parentElement!.querySelector('svg[data-mark="heart"]')).not.toBeNull();
    },
  );
});

describe('what the page no longer says', () => {
  beforeEach(() => fetchGoals.mockResolvedValue(donationGoalsFixture()));

  it.each(LOCALES)('%s: no pledge card, pillars, report promise or hero photo', async locale => {
    const { container } = await renderPage(locale);
    const text = container.textContent ?? '';

    expect(text).not.toMatch(/monthly impact report|rapport d'impact mensuel|تقرير تأثير شهري/i);
    expect(text).not.toMatch(/Zero Hungry Nights|Four pillars|quatre piliers/i);
    expect(text).not.toMatch(/5% of every project|5 % de chaque projet/i);
    expect(container.innerHTML).not.toMatch(/hero-impact|#ff7973|animate-float/i);
    // The partners copy that replaced it, and its one way on.
    const partner = MESSAGES[locale].humanityMission.partner;
    expect(text).toContain(partner.body);
    expect(text).toContain(partner.dashboard);
    expect(screen.getByRole('link', { name: partner.cta })).toHaveAttribute('href', '/companies');
  });

  it.each(LOCALES)('%s: metadata names the five goals and never more', async locale => {
    const meta = await generateMetadata({ params: Promise.resolve({ locale }) });
    const { title, description } = MESSAGES[locale].humanityMission.meta;

    expect(JSON.stringify(meta.title)).toContain(title);
    expect(meta.description).toBe(description);
    expect(description).not.toMatch(
      /warmth|chaleur|دفء|education|éducation|تعليم|food,|nourriture/i,
    );
    if (locale !== 'ar') expect(description.length).toBeLessThanOrEqual(160);
  });
});
