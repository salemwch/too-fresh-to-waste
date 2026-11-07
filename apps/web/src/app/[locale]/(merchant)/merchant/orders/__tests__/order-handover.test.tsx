import { render, screen, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';

import { OrderCard, OrderDetailContent } from '@/components/dashboard/merchant/orders/orders-page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { MerchantOrder, OrderStatus } from '@/types/dashboard';

/**
 * The merchant's view of a handed-over order, for pickup and delivery alike
 * (`.claude/work/order-handover-code.md`, finding 7):
 *
 *   - A delivered order has its own "delivered" banner, as a picked-up one has
 *     "picked up".
 *   - The payment chip reads the order's payment status for every method: a
 *     cash order the customer paid at the counter or at the door reads "Paid",
 *     not "Pay at pickup". An unpaid cash delivery reads "Pay on delivery".
 *   - New handover codes are four digits; an old order keeps its six.
 *
 * Expected sets are written out by hand over every status. Rendered with the
 * real messages, as the merchant layout provides them.
 */

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const label = (locale: Locale, key: string): string =>
  (
    createTranslator({
      locale,
      messages: MESSAGES[locale] as NonNullable<Parameters<typeof createTranslator>[0]['messages']>,
      namespace: 'dashboard.merchantOrders' as never,
    }) as unknown as (key: string) => string
  )(key);

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
});
afterEach(() => {
  // A missing message renders its key path and reports here; none may.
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

const order = (overrides: Partial<MerchantOrder> = {}): MerchantOrder => ({
  _id: 'order-1',
  orderNumber: 'ORD-1',
  status: 'confirmed',
  paymentStatus: 'pending',
  paymentDetails: { method: 'cash', currency: 'TND' },
  customerId: {
    _id: 'cust-1',
    firstName: 'Amira',
    lastName: 'Ben Ali',
    email: 'amira@example.com',
  },
  establishmentId: 'est-1',
  items: [],
  pricing: { subtotal: 10, discountAmount: 0, taxAmount: 0, currency: 'TND' },
  pickupDetails: { pickupCode: '0427' },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...overrides,
});

const ALL_STATUSES: readonly OrderStatus[] = [
  'pending',
  'pending_payment',
  'reserved',
  'confirmed',
  'ready_for_pickup',
  'picked_up',
  'driver_assigned',
  'out_for_delivery',
  'delivered',
  'completed',
  'cancelled',
  'expired',
  'refunded',
];

describe('the handed-over banner', () => {
  const BANNER: Partial<Record<OrderStatus, string>> = {
    picked_up: 'confirmedPickup',
    completed: 'confirmedPickup',
    delivered: 'confirmedDelivery',
  };

  it.each(ALL_STATUSES)('%s', status => {
    const deliveryMode = status === 'delivered' ? 'delivery' : 'pickup';
    renderIn(
      'en',
      <OrderDetailContent order={order({ status, deliveryMode })} onCancel={jest.fn()} />,
    );

    const expected = BANNER[status];
    expect(screen.queryAllByText(label('en', 'confirmedPickup')).length > 0).toBe(
      expected === 'confirmedPickup',
    );
    expect(screen.queryAllByText(label('en', 'confirmedDelivery')).length > 0).toBe(
      expected === 'confirmedDelivery',
    );
  });

  it.each(['en', 'fr', 'ar'] as const)('says "delivered" in %s', locale => {
    renderIn(
      locale,
      <OrderDetailContent
        order={order({ status: 'delivered', deliveryMode: 'delivery' })}
        onCancel={jest.fn()}
      />,
    );

    expect(screen.getByText(label(locale, 'confirmedDelivery'))).toBeInTheDocument();
    expect(screen.queryByText(label(locale, 'confirmedPickup'))).toBeNull();
  });
});

describe('the payment chip', () => {
  /** The chip on the list card: the one PaymentIndicator on it. */
  const chipText = (o: MerchantOrder) => {
    const { container } = renderIn('en', <OrderCard order={o} onClick={jest.fn()} />);
    const chip = container.querySelector('[data-payment-chip]');
    return chip?.textContent ?? null;
  };

  it.each([
    // Paid is paid, whatever the method: the cash was taken at the counter or the door.
    [
      'a delivered cash order',
      { status: 'delivered', deliveryMode: 'delivery', paymentStatus: 'paid' },
      'paymentPaid',
    ],
    ['a picked-up cash order', { status: 'picked_up', paymentStatus: 'paid' }, 'paymentPaid'],
    [
      'a paid pay-on-delivery order',
      {
        status: 'delivered',
        deliveryMode: 'delivery',
        paymentStatus: 'paid',
        paymentDetails: { method: 'pay_on_delivery', currency: 'TND' },
      },
      'paymentPaid',
    ],
    [
      'a paid online order',
      { paymentStatus: 'paid', paymentDetails: { method: 'online', currency: 'TND' } },
      'paymentPaid',
    ],
    [
      'a completed online order',
      { paymentStatus: 'completed', paymentDetails: { method: 'online', currency: 'TND' } },
      'paymentPaid',
    ],
    // Not paid yet: where the customer will pay.
    ['an unpaid cash pickup', { status: 'confirmed' }, 'paymentPayAtPickup'],
    [
      'an unpaid legacy order (no deliveryMode)',
      { status: 'reserved', deliveryMode: undefined },
      'paymentPayAtPickup',
    ],
    [
      'an unpaid cash delivery',
      { status: 'out_for_delivery', deliveryMode: 'delivery' },
      'paymentMethodDelivery',
    ],
    // Online states keep their own chips.
    [
      'a failed online payment',
      { paymentStatus: 'failed', paymentDetails: { method: 'online', currency: 'TND' } },
      'paymentFailed',
    ],
    [
      'a refunded online payment',
      { paymentStatus: 'refunded', paymentDetails: { method: 'online', currency: 'TND' } },
      'paymentRefunded',
    ],
    [
      'an online order awaiting payment',
      { status: 'pending_payment', paymentDetails: { method: 'online', currency: 'TND' } },
      'paymentAwaitingPayment',
    ],
  ] as const)('%s reads %s', (_label, overrides, key) => {
    expect(chipText(order(overrides as Partial<MerchantOrder>))).toBe(label('en', key));
  });

  /*
   * Nobody will pay for an order that is closed: "Pay at pickup" on a cancelled
   * order tells the merchant to expect money that is not coming.
   */
  describe.each([
    ['cash pickup', { deliveryMode: 'pickup' }, 'paymentPayAtPickup'],
    ['cash delivery', { deliveryMode: 'delivery' }, 'paymentMethodDelivery'],
    [
      'pay-on-delivery',
      {
        deliveryMode: 'delivery',
        paymentDetails: { method: 'pay_on_delivery', currency: 'TND' },
      },
      'paymentMethodDelivery',
    ],
    ['online', { paymentDetails: { method: 'online', currency: 'TND' } }, 'paymentAwaitingPayment'],
  ] as const)('an unpaid %s order', (_label, overrides, key) => {
    const CLOSED: readonly OrderStatus[] = ['cancelled', 'expired', 'refunded'];

    it.each(ALL_STATUSES)('%s', status => {
      const text = chipText(order({ ...(overrides as Partial<MerchantOrder>), status }));

      expect(text).toBe(CLOSED.includes(status) ? null : label('en', key));
    });
  });

  // What did happen to the money stays said, closed or not.
  it.each([
    ['a paid order later cancelled', { status: 'cancelled', paymentStatus: 'paid' }, 'paymentPaid'],
    [
      'a failed online payment, cancelled',
      {
        status: 'cancelled',
        paymentStatus: 'failed',
        paymentDetails: { method: 'online', currency: 'TND' },
      },
      'paymentFailed',
    ],
    [
      'a refunded online order',
      {
        status: 'refunded',
        paymentStatus: 'refunded',
        paymentDetails: { method: 'online', currency: 'TND' },
      },
      'paymentRefunded',
    ],
    ['a refunded cash order', { status: 'refunded', paymentStatus: 'refunded' }, 'paymentRefunded'],
  ] as const)('%s reads %s', (_label, overrides, key) => {
    expect(chipText(order(overrides as Partial<MerchantOrder>))).toBe(label('en', key));
  });
});

describe('the waiting line under the code', () => {
  const ACTIVE_STATUSES: readonly OrderStatus[] = [
    'pending',
    'pending_payment',
    'reserved',
    'confirmed',
    'ready_for_pickup',
    'driver_assigned',
    'out_for_delivery',
  ];

  describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
    // Nobody confirms anything on an app at the door: the driver types the code.
    it.each(ACTIVE_STATUSES)('a delivery order at %s says the driver takes it', status => {
      renderIn(
        locale,
        <OrderDetailContent
          order={order({ status, deliveryMode: 'delivery' })}
          onCancel={jest.fn()}
        />,
      );

      const block = within(screen.getByTestId('pickup-code-block'));
      expect(block.getByText(label(locale, 'waitingDelivery'))).toBeInTheDocument();
      expect(block.queryByText(label(locale, 'waitingPickup'))).toBeNull();
      // Written on the bag, the code would be readable by the driver, who could
      // then close the order without the customer.
      expect(block.getByText(label(locale, 'pickupCodeHintDelivery'))).toBeInTheDocument();
      expect(block.queryByText(label(locale, 'pickupCodeHint'))).toBeNull();
    });

    it.each(ACTIVE_STATUSES)("a pickup order at %s keeps the customer's app", status => {
      renderIn(
        locale,
        <OrderDetailContent
          order={order({ status, deliveryMode: 'pickup' })}
          onCancel={jest.fn()}
        />,
      );

      const block = within(screen.getByTestId('pickup-code-block'));
      expect(block.getByText(label(locale, 'waitingPickup'))).toBeInTheDocument();
      expect(block.queryByText(label(locale, 'waitingDelivery'))).toBeNull();
      expect(block.getByText(label(locale, 'pickupCodeHint'))).toBeInTheDocument();
      expect(block.queryByText(label(locale, 'pickupCodeHintDelivery'))).toBeNull();
    });
  });

  it('an order from before delivery existed reads as a pickup', () => {
    renderIn('en', <OrderDetailContent order={order()} onCancel={jest.fn()} />);

    expect(screen.getByText(label('en', 'waitingPickup'))).toBeInTheDocument();
  });

  it('the two lines differ in every locale, so the branch is visible', () => {
    for (const locale of ['en', 'fr', 'ar'] as const) {
      expect(label(locale, 'waitingDelivery')).not.toBe(label(locale, 'waitingPickup'));
    }
  });
});

describe('a refunded order', () => {
  it('is history: no code to hand over, nothing to cancel', () => {
    renderIn(
      'en',
      <OrderDetailContent
        order={order({ status: 'refunded', paymentStatus: 'refunded' })}
        onCancel={jest.fn()}
      />,
    );

    expect(screen.queryByTestId('pickup-code-block')).toBeNull();
    expect(screen.queryByText(label('en', 'cancelOrder'))).toBeNull();
  });
});

describe('the handover code', () => {
  const digitsIn = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-code-digit]'), el => el.textContent);

  it('shows a new order four digits, leading zero kept', () => {
    renderIn('en', <OrderDetailContent order={order()} onCancel={jest.fn()} />);

    const block = screen.getByTestId('pickup-code-block');
    expect(digitsIn(block)).toEqual(['0', '4', '2', '7']);
  });

  it('shows an order placed before the change its six digits', () => {
    renderIn(
      'en',
      <OrderDetailContent
        order={order({ pickupDetails: { pickupCode: '123456' } })}
        onCancel={jest.fn()}
      />,
    );

    expect(digitsIn(screen.getByTestId('pickup-code-block'))).toHaveLength(6);
  });

  it('holds four empty places while no code is assigned yet', () => {
    renderIn(
      'en',
      <OrderDetailContent order={order({ pickupDetails: {} })} onCancel={jest.fn()} />,
    );

    expect(digitsIn(screen.getByTestId('pickup-code-block'))).toEqual(['-', '-', '-', '-']);
  });

  it('shows the four digits on the list card too', () => {
    const { container } = renderIn('en', <OrderCard order={order()} onClick={jest.fn()} />);

    expect(
      within(container)
        .getAllByText(/^[0-9]$/u)
        .map(el => el.textContent),
    ).toEqual(['0', '4', '2', '7']);
  });
});
