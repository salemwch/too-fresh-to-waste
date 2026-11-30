/**
 * PrizeInfoModal - the "how the grand prize works" sheet.
 *
 * It prints the season's discount percent twice (the tier title and its
 * description) and the rank the discount starts at. The percent is the
 * season's, set by the admin; an API older than the field sends none, and a
 * malformed value is never printed: both read as 10.
 */
import { render as renderUnthemed } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { PrizeInfoModal } from '../PrizeInfoModal';

/** The Text atom reads the theme, so every render here gets the provider. */
const ThemeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider defaultTheme='light'>{children}</ThemeProvider>
);
const render: typeof renderUnthemed = (ui, options) =>
  renderUnthemed(ui, { wrapper: ThemeWrapper, ...options });

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const fill = (template: string, values: Record<string, string | number>): string =>
  Object.entries(values).reduce(
    (out, [key, value]) => out.replace(`{{${key}}}`, String(value)),
    template,
  );

const renderSheet = (over: { discountPercent?: number | undefined; prizeRanks?: number } = {}) =>
  render(
    <PrizeInfoModal
      visible
      onClose={jest.fn()}
      daysLeft={5}
      {...(over.prizeRanks !== undefined && { prizeRanks: over.prizeRanks })}
      discountPercent={over.discountPercent}
    />,
  );

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('PrizeInfoModal - the discount percent', () => {
  it.each([
    ['en', en.leaderboard],
    ['fr', fr.leaderboard],
    // Arabic (RTL): the percent sign is the Arabic one, after the number.
    ['ar', ar.leaderboard],
  ])('prints the season percent in the title and the description in %s', async (lang, L) => {
    await i18n.changeLanguage(lang);

    const screen = renderSheet({ discountPercent: 15 });

    expect(screen.getByText(fill(L.prizeDiscount, { percent: 15 }))).toBeTruthy();
    expect(screen.getByText(fill(L.prizeDiscountDesc, { percent: 15 }))).toBeTruthy();
    expect(screen.queryByText(fill(L.prizeDiscount, { percent: 10 }))).toBeNull();
  });

  it.each([
    ['absent', undefined],
    ['zero', 0],
    ['over 100', 101],
    ['NaN', Number.NaN],
  ])('prints 10 when the percent is %s', (_label, percent) => {
    const screen = renderSheet({ discountPercent: percent });

    expect(screen.getByText(fill(en.leaderboard.prizeDiscount, { percent: 10 }))).toBeTruthy();
    expect(screen.getByText(fill(en.leaderboard.prizeDiscountDesc, { percent: 10 }))).toBeTruthy();
  });
});

describe('PrizeInfoModal - the discount rank', () => {
  it('starts the discount right after the season prize ranks', () => {
    const screen = renderSheet({ prizeRanks: 5 });

    expect(screen.getByText(fill(en.leaderboard.prizeDiscountRank, { rank: 6 }))).toBeTruthy();
  });

  it('falls back to the default prize ranks', () => {
    const screen = renderSheet();

    expect(screen.getByText(fill(en.leaderboard.prizeDiscountRank, { rank: 4 }))).toBeTruthy();
  });
});

describe('PrizeInfoModal - who can win the grand prize', () => {
  // The first half of 2027: 00:00 Tunis on 1 January to 00:00 Tunis on 1 July,
  // the end excluded.
  const rule = {
    minimumBags: 18,
    startsAt: '2026-12-31T23:00:00.000Z',
    endsAt: '2027-06-30T23:00:00.000Z',
  };
  /** Arabic digits as this ICU writes them (Latin in Node, Arabic-Indic on some phones). */
  const arDigits = (n: number): string => n.toLocaleString('ar');
  // Written out, not formatted: the season's first and last day in Tunis.
  const DATES: Record<string, { start: string; end: string }> = {
    en: { start: '1 Jan', end: '30 Jun' },
    fr: { start: '1 janv.', end: '30 juin' },
    ar: { start: `${arDigits(1)} يناير`, end: `${arDigits(30)} يونيو` },
  };
  const dates = (lang: string) => DATES[lang] ?? { start: '', end: '' };
  const renderRule = (seasonRule: typeof rule | undefined, prizeRanks = 3) =>
    render(
      <PrizeInfoModal
        visible
        onClose={jest.fn()}
        daysLeft={5}
        prizeRanks={prizeRanks}
        discountPercent={15}
        seasonRule={seasonRule}
      />,
    );

  it.each([
    ['en', en.leaderboard],
    ['fr', fr.leaderboard],
    ['ar', ar.leaderboard],
  ])(
    'states the season minimum, its dates, the pass-over and the discount in %s',
    async (lang, L) => {
      await i18n.changeLanguage(lang);

      const screen = renderRule(rule);

      expect(screen.getByText(L.whoCanWinTitle)).toBeTruthy();
      // 18 is "other" in en and fr and "many" in Arabic: the CLDR form, not the code's pick.
      const form = new Intl.PluralRules(lang).select(18);
      const template = (L as Record<string, string>)[`qualifyRule_${form}`] ?? '';
      expect(screen.getByText(fill(fill(template, { count: 18 }), dates(lang)))).toBeTruthy();
      expect(screen.getByText(L.passesRule)).toBeTruthy();
    },
  );

  /*
   * The phone's zone must not move the days: in Tunis the end itself reads
   * "1 Jul" and in UTC the start reads "31 Dec". Node rereads TZ when it is set.
   */
  describe.each(['Africa/Tunis', 'UTC'])('on a phone set to %s', zone => {
    const before = process.env['TZ'];
    beforeAll(() => {
      process.env['TZ'] = zone;
    });
    afterAll(() => {
      process.env['TZ'] = before;
    });

    it('names the season 1 Jan to 30 Jun, its first and last Tunis days', async () => {
      await i18n.changeLanguage('en');

      const screen = renderRule(rule);

      const form = new Intl.PluralRules('en').select(18);
      const template = (en.leaderboard as Record<string, string>)[`qualifyRule_${form}`] ?? '';
      expect(
        screen.getByText(fill(fill(template, { count: 18 }), { start: '1 Jan', end: '30 Jun' })),
      ).toBeTruthy();
    });
  });

  it('says the top N qualified players win, and the one player when one rank wins', () => {
    expect(
      renderRule(rule, 3).getByText(fill(en.leaderboard.winnersRule_other, { count: 3 })),
    ).toBeTruthy();
    expect(renderRule(rule, 1).getByText(en.leaderboard.winnersRule_one)).toBeTruthy();
  });

  it('gives the discount bar as one bag with the season percent', () => {
    const screen = renderRule(rule);

    expect(
      screen.getByText(fill(fill(en.leaderboard.discountRule_one, { count: 1 }), { percent: 15 })),
    ).toBeTruthy();
  });

  it('is left out with no running season, never guessed', () => {
    expect(renderRule(undefined).queryByTestId('prize-info-season-rule')).toBeNull();
  });

  it('is left out when a season date does not parse, so no "Invalid Date" is printed', () => {
    const screen = renderRule({ ...rule, endsAt: 'not a date' });

    expect(screen.queryByTestId('prize-info-season-rule')).toBeNull();
    expect(screen.queryByText(/Invalid Date/)).toBeNull();
  });
});
