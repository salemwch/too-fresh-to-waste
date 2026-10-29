/**
 * OrderCard - the pickup line moves on with the Tunis day while the orders
 * list is open. It reads today from useTunisToday, so an order for tomorrow
 * says "Tomorrow" at 23:59 and "Today" a minute later, with no refresh.
 */

import { act, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import en from '@/i18n/locales/en.json';
import { makeOrder } from '@/test-utils/fixtures/order';

import { OrderCard } from '../OrderCard';

jest.mock('@/hooks/usePressGuard', () => ({
  usePressGuard: (fn: () => void) => ({ guardedPress: fn, isGuarded: false }),
}));

const START = '10:00';
const END = '12:30';

const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template.replace(/\{\{\s*(\w+)\s*\}\}/gu, (_match, name: string) => values[name] ?? '');

const lineFor = (date: string): string =>
  fill(en.orders.pickupWindow, { date, start: START, end: END });

beforeEach(async () => {
  await i18n.changeLanguage('en');
  jest.useFakeTimers({ now: new Date('2026-10-28T22:59:30.000Z') }); // 23:59:30 in Tunis
});

afterEach(() => {
  jest.useRealTimers();
});

it('says Tomorrow before midnight and Today after it, with the list still open', () => {
  const order = makeOrder({
    pickupDetails: {
      ...makeOrder().pickupDetails,
      scheduledDate: '2026-10-29T09:00:00.000Z', // 10:00 on the 29th in Tunis
      timeSlot: { startTime: START, endTime: END },
    },
  });
  render(
    <ThemeProvider>
      <OrderCard order={order} onPress={() => undefined} />
    </ThemeProvider>,
  );
  expect(screen.getByText(lineFor(en.orders.pickupDayTomorrow))).toBeTruthy();

  act(() => {
    jest.advanceTimersByTime(60_000);
  });

  expect(screen.getByText(lineFor(en.orders.pickupDayToday))).toBeTruthy();
  expect(screen.queryByText(lineFor(en.orders.pickupDayTomorrow))).toBeNull();
});
