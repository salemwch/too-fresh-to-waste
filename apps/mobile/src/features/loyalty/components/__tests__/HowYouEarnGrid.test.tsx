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
 *
 * The Write Review card shows the most one bag earns (its review plus a video
 * post), which only the server knows: "See how" until it says, then
 * "Up to +N" through its own plural.
 */
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { HowYouEarnGrid } from '../HowYouEarnGrid';

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Text: ({ children, style }: { children?: unknown; style?: StyleProp<TextStyle> }) =>
      mockReact.createElement(mockRN.Text, { style }, children as React.ReactNode),
    Card: ({ children, style }: { children?: unknown; style?: StyleProp<ViewStyle> }) =>
      mockReact.createElement(
        mockRN.View,
        { style, testID: 'earn-card' },
        children as React.ReactNode,
      ),
    Icon: () => null,
  };
});

const LOCALES = { en, fr, ar } as const;
type Locale = keyof typeof LOCALES;

/** `+{count}` in the plural form the locale's CLDR rules pick for `count`. */
const signed = (locale: Locale, base: string, count: number): string => {
  const loyalty = LOCALES[locale].loyalty as unknown as Record<string, string | undefined>;
  const form = new Intl.PluralRules(locale).select(count);
  const template = loyalty[`${base}_${form}`];
  if (template === undefined) throw new Error(`no ${base}_${form} in ${locale}`);
  return template.replace('{{sign}}', '+').replace('{{count}}', String(count));
};
const signedPoints = (locale: Locale, count: number): string =>
  signed(locale, 'pointsSigned', count);

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it('shows each active method its points in the reader’s language', () => {
    const { getAllByText, getByText } = render(<HowYouEarnGrid />);

    // Save a bag (10), daily login (2), refer a friend (50). The review
    // card's points are not known yet, so it says "See how".
    expect(getAllByText(signedPoints(locale, 10))).toHaveLength(1);
    expect(getByText(signedPoints(locale, 2))).toBeTruthy();
    expect(getByText(signedPoints(locale, 50))).toBeTruthy();
    expect(getByText(LOCALES[locale].loyalty.earnWriteReviewSeeHow)).toBeTruthy();
  });

  it('shows the Write Review card the most a review earns, once the server says', () => {
    const { getByText, queryByText } = render(<HowYouEarnGrid reviewUpTo={30} />);

    expect(getByText(signed(locale, 'earnWriteReviewUpTo', 30))).toBeTruthy();
    expect(queryByText(LOCALES[locale].loyalty.earnWriteReviewSeeHow)).toBeNull();
  });
});

it('shows Arabic readers no Latin "pts"', async () => {
  await i18n.changeLanguage('ar');

  const { queryByText } = render(<HowYouEarnGrid />);

  expect(queryByText(/pts/u)).toBeNull();
});

it('opens Write Review from its card, and the referral sheet from its own', () => {
  const onReviewPress = jest.fn();
  const onReferPress = jest.fn();
  const { getByLabelText } = render(
    <HowYouEarnGrid onReviewPress={onReviewPress} onReferPress={onReferPress} reviewUpTo={30} />,
  );

  fireEvent.press(getByLabelText(en.loyalty.earnWriteReview));
  expect(onReviewPress).toHaveBeenCalledTimes(1);
  expect(onReferPress).not.toHaveBeenCalled();

  fireEvent.press(getByLabelText(en.loyalty.earnReferFriend));
  expect(onReferPress).toHaveBeenCalledTimes(1);
});

/*
 * "Connexion quotidienne" wraps to two lines in French and made its card
 * taller than the one beside it. A row's cells stretch to the tallest; each
 * card must fill its cell, with its points on the bottom edge so they line up
 * across the row. Jest cannot measure, so the styles that do it are held here.
 */
it('keeps the cards of a row the same height, points level', async () => {
  await i18n.changeLanguage('fr');
  const { getAllByTestId, getByText } = render(<HowYouEarnGrid />);

  const cards = getAllByTestId('earn-card');
  expect(cards).toHaveLength(4);
  for (const card of cards) {
    expect(StyleSheet.flatten(card.props['style'] as StyleProp<ViewStyle>)).toMatchObject({
      flex: 1,
    });
  }
  expect(
    StyleSheet.flatten(getByText(signedPoints('fr', 2)).props['style'] as StyleProp<TextStyle>),
  ).toMatchObject({
    marginTop: 'auto',
  });
});
