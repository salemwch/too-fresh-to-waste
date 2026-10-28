/**
 * PrizeTierCards - the "your tier" marker.
 *
 * The marker is a promise: it tells the user which prize they are on track
 * for. An account with 0 points is on track for none (the server refuses both
 * claims), so neither card may carry it.
 */

import { render as renderUnthemed } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { PrizeTierCards } from '../PrizeTierCards';

import type { RowTier } from '../../../utils/prizeTiers';

/** The Text atom reads the theme, so every render here gets the provider. */
const ThemeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider defaultTheme='light'>{children}</ThemeProvider>
);
const render: typeof renderUnthemed = (ui, options) =>
  renderUnthemed(ui, { wrapper: ThemeWrapper, ...options });

const YOU = '✓ You';

describe('PrizeTierCards', () => {
  it.each<[RowTier, number]>([
    ['grandPrize', 1],
    ['discount', 1],
    ['none', 0],
  ])('a user on the %s tier sees %i marker', (userTier, markers) => {
    const screen = render(<PrizeTierCards userTier={userTier} prizeRanks={3} />);

    expect(screen.queryAllByText(YOU)).toHaveLength(markers);
  });
});

/**
 * The discount card names the season's percent, set by the admin. An API
 * older than the field sends none (and a malformed value is never printed),
 * which reads as 10, the percent every season ran at before.
 */
describe('PrizeTierCards - the discount percent', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  const label = (template: string, percent: number): string =>
    template.replace('{{percent}}', String(percent));

  it.each([
    ['en', en.leaderboard.prizeDiscount],
    ['fr', fr.leaderboard.prizeDiscount],
    ['ar', ar.leaderboard.prizeDiscount],
  ])('names the season percent in %s', async (lang, template) => {
    await i18n.changeLanguage(lang);

    const screen = render(
      <PrizeTierCards userTier='discount' prizeRanks={3} discountPercent={15} />,
    );

    expect(screen.getByText(label(template, 15))).toBeTruthy();
    expect(screen.queryByText(label(template, 10))).toBeNull();
  });

  it.each([
    ['absent', undefined],
    ['zero', 0],
    ['over 100', 101],
    ['NaN', Number.NaN],
  ])('falls back to 10 when the percent is %s', (_label, percent) => {
    const screen = render(
      <PrizeTierCards userTier='discount' prizeRanks={3} discountPercent={percent} />,
    );

    expect(screen.getByText(label(en.leaderboard.prizeDiscount, 10))).toBeTruthy();
  });
});
