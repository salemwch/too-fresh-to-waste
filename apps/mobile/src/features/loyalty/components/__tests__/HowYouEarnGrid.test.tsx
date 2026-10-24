/**
 * HowYouEarnGrid - the ways to earn points on the loyalty screen.
 *
 * The points were written as `'+10 pts'` in the method table, so an Arabic
 * reader saw Latin "pts" next to Arabic labels. They now go through the
 * `loyalty.pointsSigned` plural. The expected text is built from the locale
 * file with `Intl.PluralRules`, not from i18next. Arabic picks a different
 * category for 2 (two), 10 (few) and 50 (many), but only `few` has its own
 * word, so the case that fails is a count that never reaches `t()` (10 would
 * read the singular). A swap between `two` and `many` reads the same text and
 * cannot be seen here.
 */
import { render } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { HowYouEarnGrid } from '../HowYouEarnGrid';

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Text: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
    Card: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.View, null, children as React.ReactNode),
    Icon: () => null,
  };
});

const LOCALES = { en, fr, ar } as const;
type Locale = keyof typeof LOCALES;

/** `+{count}` in the plural form the locale's CLDR rules pick for `count`. */
const signedPoints = (locale: Locale, count: number): string => {
  const loyalty = LOCALES[locale].loyalty as unknown as Record<string, string | undefined>;
  const form = new Intl.PluralRules(locale).select(count);
  const template = loyalty[`pointsSigned_${form}`];
  if (template === undefined) throw new Error(`no pointsSigned_${form} in ${locale}`);
  return template.replace('{{sign}}', '+').replace('{{count}}', String(count));
};

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it('shows each active method its points in the reader’s language', () => {
    const { getAllByText, getByText } = render(<HowYouEarnGrid />);

    // Save a bag (10), daily login (2), refer a friend (50). The review card
    // also gives 10 but is not active yet, so it shows "coming soon" instead.
    expect(getAllByText(signedPoints(locale, 10))).toHaveLength(1);
    expect(getByText(signedPoints(locale, 2))).toBeTruthy();
    expect(getByText(signedPoints(locale, 50))).toBeTruthy();
    expect(getByText(LOCALES[locale].common.comingSoon)).toBeTruthy();
  });
});

it('shows Arabic readers no Latin "pts"', async () => {
  await i18n.changeLanguage('ar');

  const { queryByText } = render(<HowYouEarnGrid />);

  expect(queryByText(/pts/u)).toBeNull();
});
