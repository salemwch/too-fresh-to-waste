/**
 * The OrderCard status badge is translated. It used to be hard-coded English
 * ("Awaiting Payment" for an order waiting for payment), so a French or Arabic
 * customer read English on the orders list, and the three delivery statuses
 * fell through to "Unknown".
 *
 * The expected labels are read from each locale file, the same keys the
 * OrderDetails badge uses (`getStatusBadge`).
 */

import { OrderStatus } from '@foodwaste/shared';
import { render, screen } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';
import { StyleSheet } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { makeOrder } from '@/test-utils/fixtures/order';

import { OrderCard } from '../OrderCard';

jest.mock('@/hooks/usePressGuard', () => ({
  usePressGuard: (fn: () => void) => ({ guardedPress: fn, isGuarded: false }),
}));

const noop = () => undefined;

const renderCard = (status: OrderStatus) =>
  render(
    <ThemeProvider>
      <OrderCard order={makeOrder({ status })} onPress={noop} />
    </ThemeProvider>,
  );

beforeAll(() => {
  i18next.addResourceBundle('fr', 'translation', fr, true, true);
  i18next.addResourceBundle('ar', 'translation', ar, true, true);
});

afterEach(async () => {
  await i18next.changeLanguage('en');
});

describe.each([
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const)('%s', (locale, bundle) => {
  beforeEach(async () => {
    await i18next.changeLanguage(locale);
  });

  it('labels an order waiting for payment in the customer language', () => {
    renderCard(OrderStatus.PENDING_PAYMENT);
    expect(screen.getByText(bundle.orders.statusPendingPayment)).toBeTruthy();
    if (locale !== 'en') expect(screen.queryByText('Awaiting Payment')).toBeNull();
  });

  it.each([
    [OrderStatus.DRIVER_ASSIGNED, 'statusDriverAssigned'],
    [OrderStatus.OUT_FOR_DELIVERY, 'statusOutForDelivery'],
    [OrderStatus.DELIVERED, 'statusDelivered'],
    [OrderStatus.EXPIRED, 'statusExpired'],
  ] as const)('labels %s with its own translated name, never "Unknown"', (status, key) => {
    renderCard(status);
    expect(screen.getByText(bundle.orders[key])).toBeTruthy();
    expect(screen.queryByText('Unknown')).toBeNull();
  });
});

/*
 * The badge tint, by meaning. The three delivery statuses had no entry and fell
 * to the grey "unknown" tint, so a delivered order looked like a closed one
 * while a picked-up order was green. Written out by hand over the whole enum.
 */
describe('the badge tint', () => {
  const WAITING = { bg: '#FEF3C7', text: '#92400E' };
  const IN_PROGRESS = { bg: '#DBEAFE', text: '#1E40AF' };
  const SUCCESS = { bg: '#D1FAE5', text: '#065F46' };
  const CLOSED = { bg: '#FEE2E2', text: '#991B1B' };
  const NEUTRAL = { bg: '#F5F5F5', text: '#616161' };

  const EXPECTED: Record<OrderStatus, { bg: string; text: string }> = {
    [OrderStatus.PENDING]: WAITING,
    [OrderStatus.PENDING_PAYMENT]: WAITING,
    [OrderStatus.RESERVED]: IN_PROGRESS,
    [OrderStatus.CONFIRMED]: IN_PROGRESS,
    [OrderStatus.DRIVER_ASSIGNED]: IN_PROGRESS,
    [OrderStatus.OUT_FOR_DELIVERY]: IN_PROGRESS,
    [OrderStatus.READY_FOR_PICKUP]: SUCCESS,
    [OrderStatus.PICKED_UP]: SUCCESS,
    [OrderStatus.DELIVERED]: SUCCESS,
    [OrderStatus.COMPLETED]: SUCCESS,
    [OrderStatus.CANCELLED]: CLOSED,
    [OrderStatus.EXPIRED]: NEUTRAL,
    [OrderStatus.REFUNDED]: NEUTRAL,
  };

  const badgeOf = (status: OrderStatus) => {
    renderCard(status);
    const label = screen.getByText(i18next.t(`orders.${STATUS_KEYS[status]}`));
    const text = StyleSheet.flatten(label.props['style']) as { color?: string };
    // The nearest view that paints a background: the badge itself.
    let node = label.parent;
    let bg: { backgroundColor?: string } = {};
    while (node !== null && bg.backgroundColor === undefined) {
      bg = (StyleSheet.flatten(node.props['style']) ?? {}) as { backgroundColor?: string };
      node = node.parent;
    }
    return { bg: bg.backgroundColor?.toUpperCase(), text: text.color?.toUpperCase() };
  };

  const STATUS_KEYS: Record<OrderStatus, string> = {
    [OrderStatus.PENDING]: 'statusPending',
    [OrderStatus.PENDING_PAYMENT]: 'statusPendingPayment',
    [OrderStatus.RESERVED]: 'statusReserved',
    [OrderStatus.CONFIRMED]: 'statusConfirmed',
    [OrderStatus.DRIVER_ASSIGNED]: 'statusDriverAssigned',
    [OrderStatus.OUT_FOR_DELIVERY]: 'statusOutForDelivery',
    [OrderStatus.READY_FOR_PICKUP]: 'statusReady',
    [OrderStatus.PICKED_UP]: 'statusPickedUp',
    [OrderStatus.DELIVERED]: 'statusDelivered',
    [OrderStatus.COMPLETED]: 'statusCompleted',
    [OrderStatus.CANCELLED]: 'statusCancelled',
    [OrderStatus.EXPIRED]: 'statusExpired',
    [OrderStatus.REFUNDED]: 'statusRefunded',
  };

  it.each(Object.values(OrderStatus))('%s', status => {
    expect(badgeOf(status)).toEqual({
      bg: EXPECTED[status].bg.toUpperCase(),
      text: EXPECTED[status].text.toUpperCase(),
    });
  });
});
