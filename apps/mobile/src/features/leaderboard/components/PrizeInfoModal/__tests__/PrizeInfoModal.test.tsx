/**
 * PrizeInfoModal - the "how the grand prize works" sheet.
 *
 * It prints the season's discount percent twice (the tier title and its
 * description) and the rank the discount starts at. The percent is the
 * season's, set by the admin; an API older than the field sends none, and a
 * malformed value is never printed: both read as 10.
 */
import { render } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { PrizeInfoModal } from '../PrizeInfoModal';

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
