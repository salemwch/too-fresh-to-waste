import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { ORDER_CANCELLATION_CODES, type OrderCancellationCode } from '@foodwaste/shared';

import { OrderCard, OrderDetailContent } from '@/components/dashboard/merchant/orders/orders-page';
import { ORDER_CANCELLATION_LABEL_KEYS } from '@/lib/order-cancellation';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { MerchantOrder } from '@/types/dashboard';

/**
 * A merchant whose order the platform cancelled because the store stopped
 * trading (trial ended, plan ended, admin suspension) sees why, on the card
 * and in the detail. Any other cancellation has no code and shows no reason.
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderIn(locale: Locale, ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      {ui}
    </NextIntlClientProvider>,
  );
}

const order = (cancellationCode?: OrderCancellationCode): MerchantOrder => ({
  _id: 'order-1',
  orderNumber: 'ORD-1',
  status: 'cancelled',
  paymentStatus: 'refunded',
  paymentDetails: { method: 'cash', currency: 'TND' },
  customerId: { _id: 'cust-1', firstName: 'Amira', lastName: 'Ben Ali', email: 'a@example.com' },
  establishmentId: 'est-1',
  items: [],
  pricing: { subtotal: 10, discountAmount: 0, taxAmount: 0, currency: 'TND' },
  pickupDetails: {},
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...(cancellationCode ? { cancellationCode } : {}),
});

const labelOf = (locale: Locale, code: OrderCancellationCode) =>
  MESSAGES[locale].dashboard.orderCancellation[ORDER_CANCELLATION_LABEL_KEYS[code]];

const allLabels = (locale: Locale) => ORDER_CANCELLATION_CODES.map(code => labelOf(locale, code));

const views = {
  card: (o: MerchantOrder) => <OrderCard order={o} onClick={() => {}} />,
  detail: (o: MerchantOrder) => <OrderDetailContent order={o} onCancel={() => {}} />,
} as const;

describe.each(Object.keys(views) as (keyof typeof views)[])('the order %s', view => {
  describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
    it.each([...ORDER_CANCELLATION_CODES])('shows why for %s', code => {
      renderIn(locale, views[view](order(code)));
      expect(screen.getByText(labelOf(locale, code))).toBeInTheDocument();
    });

    it('shows no reason for a cancellation without a code', () => {
      renderIn(locale, views[view](order()));
      for (const label of allLabels(locale)) expect(screen.queryByText(label)).toBeNull();
    });
  });
});
