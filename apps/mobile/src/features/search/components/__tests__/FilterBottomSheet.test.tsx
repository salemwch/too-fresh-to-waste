/**
 * FilterBottomSheet - the Home screen's filter sheet.
 *
 * Seen on a release build (2026-10-23): the sheet drew inside the Home screen,
 * and the floating tab bar is drawn over every tab screen, so the bar covered
 * the "Apply filters" button. A tap on it opened the Favourites tab instead.
 * Every other sheet with a backdrop opens in a `Modal`, which is its own window
 * above the tab bar; this one now does too, and its footer clears the system
 * navigation bar itself, as `CharityDonationBottomSheet` does.
 */
import { fireEvent, render, within } from '@testing-library/react-native';
import React from 'react';
import { Modal, StyleSheet } from 'react-native';

import i18n from '@/i18n';
import en from '@/i18n/locales/en.json';

import { FilterBottomSheet } from '../FilterBottomSheet';

import type { FilterState } from '../../types/filter.types';

let mockBottomInset = 0;
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: mockBottomInset, left: 0, right: 0 }),
}));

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

const NO_FILTERS: FilterState = {
  offerType: null,
  establishmentTypes: [],
  cuisineTypes: [],
  categories: [],
  priceRange: { min: null, max: null },
  minDiscount: null,
};

const renderSheet = (visible = true, count: { resultCount?: number; isLoading?: boolean } = {}) => {
  const onClose = jest.fn();
  const onApply = jest.fn();
  const onClear = jest.fn();
  const view = render(
    <FilterBottomSheet
      visible={visible}
      filters={NO_FILTERS}
      onClose={onClose}
      onApply={onApply}
      onClear={onClear}
      {...count}
    />,
  );
  return { ...view, onClose, onApply, onClear };
};

beforeEach(async () => {
  mockBottomInset = 0;
  await i18n.changeLanguage('en');
});

it('renders nothing while hidden', () => {
  const { toJSON } = renderSheet(false);

  expect(toJSON()).toBeNull();
});

it('draws in its own window, so the floating tab bar cannot cover the apply button', () => {
  const { UNSAFE_getByType } = renderSheet();

  const modal = UNSAFE_getByType(Modal);
  expect(modal.props['transparent']).toBe(true);
  expect(within(modal).getByText(en.search.applyFilters)).toBeTruthy();
});

it.each([0, 34])('keeps the apply button above a %ipx system navigation bar', inset => {
  mockBottomInset = inset;
  const { getByTestId } = renderSheet();

  const footer = StyleSheet.flatten(getByTestId('filter-sheet-footer').props['style']);
  expect(footer.paddingBottom).toBe(inset + 24);
});

it('closes on the Android back button without applying anything', () => {
  const { UNSAFE_getByType, onClose, onApply } = renderSheet();

  UNSAFE_getByType(Modal).props['onRequestClose']();

  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onApply).not.toHaveBeenCalled();
});

it('applies the chosen filters and closes', () => {
  const { getByText, onApply, onClose } = renderSheet();

  fireEvent.press(getByText(en.offers.types.meal_deal));
  fireEvent.press(getByText(en.search.applyFilters));

  expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ offerType: 'meal_deal' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('shows the option labels in Arabic, not their keys', async () => {
  await i18n.changeLanguage('ar');
  const ar = jest.requireActual<typeof en>('@/i18n/locales/ar.json');
  const { getByText, queryByText } = renderSheet();

  expect(getByText(ar.offers.types.meal_deal)).toBeTruthy();
  expect(getByText(ar.search.applyFilters)).toBeTruthy();
  expect(queryByText(/^(offers|search)\.[a-z_.]+$/iu)).toBeNull();
});

describe('the apply button while the count loads', () => {
  it.each([
    ['loading', { resultCount: 12, isLoading: true }, false],
    ['loaded', { resultCount: 12, isLoading: false }, true],
    ['with no count', { isLoading: false }, false],
  ])(
    '%s: keeps its label and applies at once; the count shows only once loaded',
    (_, count, countShown) => {
      const { getByText, queryByText, onApply } = renderSheet(true, count);

      fireEvent.press(getByText(en.search.applyFilters));

      expect(onApply).toHaveBeenCalledTimes(1);
      expect(queryByText('12') !== null).toBe(countShown);
    },
  );
});
