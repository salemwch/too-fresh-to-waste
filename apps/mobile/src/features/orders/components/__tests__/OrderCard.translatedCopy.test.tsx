/**
 * OrderCard - the pickup line and the bag count, rendered in French and Arabic.
 *
 * `orderCardHelpers.test.ts` drives `formatPickupDate` directly, and
 * `OrderCard.statusLabel.test.tsx` only reads the status badge. Neither renders
 * the card's own wiring, which is where these regress:
 *
 * - the card passes `i18n.language` to the date formatter; hardcoding `'en-US'`
 *   there prints "Mar 15, 2035" inside a French or Arabic sentence;
 * - the pickup line interpolates date, start and end; dropping one leaves a
 *   literal `{{start}}` on screen;
 * - the bag count passes `count`; without it the plural key has no base form
 *   and the raw key path renders.
 *
 * Expected strings come from the locale files and `Intl`, never copied here.
 */

import { render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';
import { makeOrder } from '@/test-utils/fixtures/order';

import { OrderCard } from '../OrderCard';

import type { Order } from '../../types/order.types';

jest.mock('@/hooks/usePressGuard', () => ({
  usePressGuard: (fn: () => void) => ({ guardedPress: fn, isGuarded: false }),
}));

type Bundle = typeof fr;
type Values = Readonly<Record<string, string | number>>;

const fill = (template: string, values: Values): string =>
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

/** A year that is never the current one, so the formatter prints the year too. */
const FAR_DATE = '2035-03-15T09:00:00.000Z';
const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
};
const START = '10:00';
const END = '12:30';

const item = (quantity: number): Order['items'][number] => ({
  offerId: `offer-${quantity}`,
  offerTitle: 'Surprise Bag',
  quantity,
  unitPrice: 6,
  totalPrice: 6 * quantity,
  originalPrice: 12 * quantity,
  discountAmount: 6 * quantity,
});

const orderOn = (scheduledDate: string, items: Order['items'] = [item(2)]): Order =>
  makeOrder({
    items,
    pickupDetails: {
      ...makeOrder().pickupDetails,
      scheduledDate,
      timeSlot: { startTime: START, endTime: END },
    },
  });

const renderCard = (order: Order) =>
  render(
    <ThemeProvider>
      <OrderCard order={order} onPress={() => undefined} />
    </ThemeProvider>,
  );

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe.each([
  ['fr', fr],
  ['ar', ar as unknown as Bundle],
] as const)('OrderCard in %s', (locale, t) => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it('writes a far pickup date in the language, inside the translated pickup line', () => {
    renderCard(orderOn(FAR_DATE));

    const date = new Date(FAR_DATE).toLocaleDateString(locale, DATE_OPTIONS);
    const english = new Date(FAR_DATE).toLocaleDateString('en-US', DATE_OPTIONS);

    expect(
      screen.getByText(fill(t.orders.pickupWindow, { date, start: START, end: END })),
    ).toBeTruthy();
    expect(screen.queryByText(new RegExp(english, 'u'))).toBeNull();
  });

  it('says today in the language for a pickup today', () => {
    renderCard(orderOn(new Date().toISOString()));

    expect(
      screen.getByText(
        fill(t.orders.pickupWindow, { date: t.orders.pickupDayToday, start: START, end: END }),
      ),
    ).toBeTruthy();
  });

  it('leaves no placeholder or key path on the card', () => {
    renderCard(orderOn(FAR_DATE));

    expect(screen.queryByText(/\{\{/u)).toBeNull();
    expect(screen.queryByText(/orders\.[a-zA-Z]+/u)).toBeNull();
  });

  it.each([1, 2, 5, 11])('counts %i bag(s) with the plural form the language uses', count => {
    // Split over two lines when there is more than one bag, so the count is a
    // sum of the items rather than one item's quantity.
    const items = count > 1 ? [item(count - 1), item(1)] : [item(1)];
    renderCard(orderOn(FAR_DATE, items));

    expect(screen.getByText(pluralOf(t.orders, 'bagQuantity', locale, count))).toBeTruthy();
    expect(screen.queryByText(/bagQuantity/u)).toBeNull();
  });
});
