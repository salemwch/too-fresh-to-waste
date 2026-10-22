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
