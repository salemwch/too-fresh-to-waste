/**
 * ActiveFilterChips - the chips follow an in-app language switch.
 *
 * The chip labels are translated inside a `useMemo`, so `t` has to be one of
 * its dependencies. Without it, switching language from Settings left every
 * chip in the old language while the "Clear all" beside them (translated
 * outside the memo) changed: the props do not change on a language switch, so
 * nothing else invalidates the memo. These keep the props identical across the
 * switch on purpose, which is what makes `t` the only thing that can rebuild
 * the chips.
 */

import { act, render, screen } from '@testing-library/react-native';
import React from 'react';

import { OfferType } from '@/features/offers/types/offer.types';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';

import { ActiveFilterChips } from '../ActiveFilterChips';

import type { FilterState } from '../../types/filter.types';

jest.mock('@/design-system/providers', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => 'transparent' }) }),
}));

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Text: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
    Icon: () => null,
  };
});

/** One chip of each kind the row builds. Module-level: the same object every render. */
const FILTERS: FilterState = {
  offerType: OfferType.MEAL_DEAL,
  establishmentTypes: [],
  cuisineTypes: ['italian'],
  categories: ['pizza'],
  priceRange: { min: null, max: null },
  minDiscount: null,
};

const onRemoveOfferType = jest.fn();
const onRemoveCuisineType = jest.fn();
const onRemoveCategory = jest.fn();
const onClearAll = jest.fn();

const chips = (
  <ActiveFilterChips
    filters={FILTERS}
    onRemoveOfferType={onRemoveOfferType}
    onRemoveCuisineType={onRemoveCuisineType}
    onRemoveCategory={onRemoveCategory}
    onClearAll={onClearAll}
  />
);

beforeEach(async () => {
  await i18n.changeLanguage('en');
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

it('starts in English', () => {
  render(chips);

  expect(screen.getByText(en.offers.types.meal_deal)).toBeTruthy();
  expect(screen.getByText(en.search.cuisines.italian)).toBeTruthy();
  expect(screen.getByText(en.search.foodCategories.pizza)).toBeTruthy();
});

it('rebuilds every chip in Arabic after a language switch, with the same props', async () => {
  const { rerender } = render(chips);

  await act(async () => {
    await i18n.changeLanguage('ar');
  });
  rerender(chips);

  // Translated outside the memo: proves the row did re-render in Arabic.
  expect(screen.getByText(ar.search.clearAll)).toBeTruthy();

  expect(screen.getByText(ar.offers.types.meal_deal)).toBeTruthy();
  expect(screen.getByText(ar.search.cuisines.italian)).toBeTruthy();
  expect(screen.getByText(ar.search.foodCategories.pizza)).toBeTruthy();
  expect(screen.queryByText(en.offers.types.meal_deal)).toBeNull();
  expect(screen.queryByText(en.search.cuisines.italian)).toBeNull();
});

it('announces the remove button with the Arabic chip name after the switch', async () => {
  const { rerender } = render(chips);

  await act(async () => {
    await i18n.changeLanguage('ar');
  });
  rerender(chips);

  const expected = ar.common.a11yRemoveFilter.replace('{{label}}', ar.offers.types.meal_deal);
  expect(
    screen.getByTestId('active-filter-remove-offer-meal_deal').props['accessibilityLabel'],
  ).toBe(expected);
});
