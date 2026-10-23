import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { OrderDetailContent, OrderCard } from '@/components/dashboard/merchant/orders/orders-page';
import type { MerchantOrder } from '@/types/dashboard';

/**
 * A merchant never sees or receives delivery money: no delivery fee, no
 * customer total, under any label. See `.claude/work/merchant-earnings.md`
 * (Decisions) and `orders/utils/merchant-order-view.ts` on the backend.
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
});
afterEach(() => {
  // A missing message or value renders a key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

/** Rendered with the real messages, as the merchant layout provides them. */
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

function baseOrder(overrides: Partial<MerchantOrder> = {}): MerchantOrder {
  return {
    _id: 'order-1',
    orderNumber: 'ORD-1',
    status: 'confirmed',
    paymentStatus: 'paid',
    paymentDetails: { method: 'pay_on_delivery', currency: 'TND' },
    customerId: {
      _id: 'cust-1',
      firstName: 'Amira',
      lastName: 'Ben Ali',
      email: 'amira@example.com',
    },
    establishmentId: 'est-1',
    // Distinctive, deliberately unrelated to the pricing-block fixtures below
    // so item rows never collide with the money-block assertions.
    items: [
      {
        offerId: 'offer-1',
        offerTitle: 'Panier surprise',
        quantity: 1,
        unitPrice: 99,
        totalPrice: 99,
        originalPrice: 199,
        discountAmount: 100,
      },
    ],
    pricing: { subtotal: 10, discountAmount: 10, taxAmount: 0, currency: 'TND' },
    pickupDetails: { pickupCode: '123456' },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('OrderDetailContent - a merchant never sees delivery money', () => {
  it('renders Original value, Discount and Food price, and never a fee or a total', () => {
    const order = baseOrder({
      pricing: { subtotal: 10, discountAmount: 10, taxAmount: 0, currency: 'TND' },
    });
    renderIn('en', <OrderDetailContent order={order} onCancel={jest.fn()} />);

    expect(screen.getByText('Original value')).toBeInTheDocument();
    expect(screen.getByText('TND 20.000')).toBeInTheDocument(); // subtotal + discountAmount
    expect(screen.getByText('Discount')).toBeInTheDocument();
    expect(screen.getByText('-TND 10.000')).toBeInTheDocument();
    expect(screen.getByText('Food price')).toBeInTheDocument();
    expect(screen.getByText('TND 10.000')).toBeInTheDocument();

    expect(screen.queryByText(/Tax/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Delivery Fee/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Total$/)).not.toBeInTheDocument();
  });

  it('shows no money block and no invented 0.000 when pricing is absent', () => {
    const order = baseOrder({ pricing: undefined as unknown as MerchantOrder['pricing'] });
    renderIn('en', <OrderDetailContent order={order} onCancel={jest.fn()} />);

    expect(screen.queryByText('Pricing')).not.toBeInTheDocument();
    expect(screen.queryByText(/0\.000/)).not.toBeInTheDocument();
  });

  it('hides the Discount row when discountAmount is 0', () => {
    const order = baseOrder({
      pricing: { subtotal: 10, discountAmount: 0, taxAmount: 0, currency: 'TND' },
    });
    renderIn('en', <OrderDetailContent order={order} onCancel={jest.fn()} />);

    expect(screen.queryByText('Discount')).not.toBeInTheDocument();
    // Original value (subtotal + 0) and Food price (subtotal) are both 10 here.
    expect(screen.getAllByText('TND 10.000')).toHaveLength(2);
  });

  it('does not show "Your earnings" when earnings is absent (order not yet completed)', () => {
    const order = baseOrder();
    renderIn('en', <OrderDetailContent order={order} onCancel={jest.fn()} />);

    expect(screen.queryByText('Your earnings')).not.toBeInTheDocument();
  });

  // Task-17 B3: the detail page reads `order.earnings` (A2's
  // `{ amount, verifying }`), never `order.commission.merchantAmount` -
  // `commission` alone cannot distinguish "not yet decided" from "nothing
  // owed". A stray `commission` with no `earnings` must render nothing.
  it('does not show "Your earnings" from a stray `commission` field with no `earnings`', () => {
    const order = baseOrder({ commission: { merchantAmount: 4 } });
    renderIn('en', <OrderDetailContent order={order} onCancel={jest.fn()} />);

    expect(screen.queryByText('Your earnings')).not.toBeInTheDocument();
    expect(screen.queryByText('TND 4.000')).not.toBeInTheDocument();
  });

  it('shows "Your earnings" with `earnings.amount`, not the food price, when decided', () => {
    const order = baseOrder({
      pricing: { subtotal: 10, discountAmount: 5, taxAmount: 0, currency: 'TND' },
      earnings: { amount: 4, verifying: false },
    });
    renderIn('en', <OrderDetailContent order={order} onCancel={jest.fn()} />);

    expect(screen.getByText('Your earnings')).toBeInTheDocument();
    expect(screen.getByText('TND 4.000')).toBeInTheDocument();
    // The food price (10) is still shown separately - not conflated with earnings.
    expect(screen.getByText('TND 10.000')).toBeInTheDocument();
  });

  it('shows a "being verified" note, not a figure, when earnings.verifying is true', () => {
    const order = baseOrder({ earnings: { amount: null, verifying: true } });
    renderIn('en', <OrderDetailContent order={order} onCancel={jest.fn()} />);

    expect(screen.getByText('Your earnings')).toBeInTheDocument();
    expect(screen.getByText('Being verified')).toBeInTheDocument();
  });

  it('shows nothing for a refunded order (earnings.amount null, not verifying)', () => {
    const order = baseOrder({ status: 'refunded', earnings: { amount: null, verifying: false } });
    renderIn('en', <OrderDetailContent order={order} onCancel={jest.fn()} />);

    expect(screen.queryByText('Your earnings')).not.toBeInTheDocument();
  });

  it('renders the French labels', () => {
    const order = baseOrder({ earnings: { amount: 4, verifying: false } });
    renderIn('fr', <OrderDetailContent order={order} onCancel={jest.fn()} />);

    expect(screen.getByText("Valeur d'origine")).toBeInTheDocument();
    expect(screen.getByText('Prix de la nourriture')).toBeInTheDocument();
    expect(screen.getByText('Vos gains')).toBeInTheDocument();
  });

  it('renders the Arabic labels', () => {
    const order = baseOrder({ earnings: { amount: 4, verifying: false } });
    renderIn('ar', <OrderDetailContent order={order} onCancel={jest.fn()} />);

    expect(screen.getByText('القيمة الأصلية')).toBeInTheDocument();
    expect(screen.getByText('سعر الطعام')).toBeInTheDocument();
    expect(screen.getByText('أرباحك')).toBeInTheDocument();
  });
});

describe('OrderCard (list row) - shows the food price, never the customer total', () => {
  it('shows pricing.subtotal, not pricing.total', () => {
    const order = baseOrder({
      pricing: { subtotal: 10, discountAmount: 0, taxAmount: 0, currency: 'TND' },
    });
    renderIn('en', <OrderCard order={order} onClick={jest.fn()} />);

    expect(screen.getByText('TND 10.000')).toBeInTheDocument();
  });

  it('shows the food price for a pickup cash order (what the merchant collects in store)', () => {
    const order = baseOrder({
      paymentDetails: { method: 'cash', currency: 'TND' },
      pricing: { subtotal: 15, discountAmount: 0, taxAmount: 0, currency: 'TND' },
    });
    renderIn('en', <OrderCard order={order} onClick={jest.fn()} />);

    expect(screen.getByText('TND 15.000')).toBeInTheDocument();
  });
});
