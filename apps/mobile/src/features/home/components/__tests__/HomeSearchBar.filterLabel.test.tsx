/**
 * HomeSearchBar - what a screen reader says for the filter button.
 *
 * With no sheet filter it is "Filters"; with some it is the
 * `home.a11yFilterCount` plural, passed the count the badge shows. Two edits
 * break it silently: dropping `count` (a plural-only key with no count renders
 * its key path) and inverting the ternary (a count of 0 announced when nothing
 * is set, and plain "Filters" when three are). Arabic has six plural forms, so
 * a wrong count is audible there even when French would hide it.
 */

import { render, screen } from '@testing-library/react-native';
import React from 'react';

import { EstablishmentType, OfferType } from '@/features/offers/types/offer.types';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { HomeSearchBar } from '../HomeSearchBar';

import type { FilterState } from '@/features/search/types/filter.types';

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Text: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
    Icon: () => null,
  };
});

// The chip row has its own suite; the barrel would also pull in the map sheet.
jest.mock('@/features/search/components', () => ({ ActiveFilterChips: () => null }));

type Bundle = typeof fr;

const fill = (template: string, values: Readonly<Record<string, string | number>>): string =>
  template.replace(/\{\{\s*(\w+)\s*\}\}/gu, (_match, name: string) => String(values[name]));

/** The plural form i18next picks for `count`: the locale's category, else the base key. */
const pluralOf = (
  section: Readonly<Record<string, unknown>>,
  key: string,
  locale: string,
  count: number,
): string => {
  const form = new Intl.PluralRules(locale).select(count);
  const value = section[`${key}_${form}`] ?? section[key] ?? section[`${key}_other`];
  if (typeof value !== 'string') throw new Error(`no ${key} for ${locale}`);
  return fill(value, { count });
};

const NONE: FilterState = {
  offerType: null,
  establishmentTypes: [],
  cuisineTypes: [],
  categories: [],
  priceRange: { min: null, max: null },
  minDiscount: null,
};

/** Sheet filters set, by how many the badge counts. */
const WITH_COUNT: ReadonlyArray<readonly [number, FilterState]> = [
  [1, { ...NONE, offerType: OfferType.MEAL_DEAL }],
  [2, { ...NONE, offerType: OfferType.MEAL_DEAL, cuisineTypes: ['italian', 'french'] }],
  [
    3,
    {
      ...NONE,
      offerType: OfferType.MEAL_DEAL,
      cuisineTypes: ['italian'],
      priceRange: { min: 5, max: null },
    },
  ],
];

const renderBar = (filters: FilterState) =>
  render(
    <HomeSearchBar
      searchQuery=''
      onSearchChange={jest.fn()}
      filters={filters}
      onFilterPress={jest.fn()}
      onRemoveOfferType={jest.fn()}
      onRemoveCuisineType={jest.fn()}
      onRemoveCategory={jest.fn()}
      onClearAllFilters={jest.fn()}
    />,
  );

const filterLabel = (): unknown =>
  screen.getByTestId('home-filter-button').props['accessibilityLabel'];

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe.each([
  ['fr', fr],
  ['ar', ar as unknown as Bundle],
] as const)('the filter button in %s', (locale, t) => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it('is announced as plain "Filters" when no sheet filter is set', () => {
    renderBar(NONE);

    expect(filterLabel()).toBe(t.home.a11yFilters);
  });

  it('does not count a category chosen from the rail, which the sheet cannot clear', () => {
    renderBar({ ...NONE, establishmentTypes: [EstablishmentType.BAKERY] });

    expect(filterLabel()).toBe(t.home.a11yFilters);
  });

  it.each(WITH_COUNT)(
    'announces %i active filter(s) in the matching plural form',
    (count, filters) => {
      renderBar(filters);

      expect(filterLabel()).toBe(pluralOf(t.home, 'a11yFilterCount', locale, count));
      expect(screen.getByText(String(count))).toBeTruthy();
    },
  );
});
