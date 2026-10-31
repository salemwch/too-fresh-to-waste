/**
 * `isCompletedAndPaid` (owner ruling R2, 2026-10-31): a successful purchase
 * is an order completed AND paid. Driven over every order status, for each
 * fulfilment and payment way, so a status added later is decided here, not
 * in production: only the completion statuses of its own chain count, and
 * only when paid.
 */
import { OrderStatus, PaymentStatus } from '@foodwaste/shared';

import {
  isCompletedAndPaid,
  isOnlinePaymentOrder,
  type PaidCompletionFacts,
} from '../utils/completed-and-paid.util';

const ALL = Object.values(OrderStatus);
const PICKUP_DONE: string[] = [OrderStatus.PICKED_UP, OrderStatus.COMPLETED];
const IN_FULL = { collectedCash: 14, shortfall: 0 };

const pickup = (status: string, extra: Partial<PaidCompletionFacts> = {}): PaidCompletionFacts => ({
  status,
  deliveryMode: 'pickup',
  paymentStatus: PaymentStatus.PAID,
  paymentDetails: { method: 'cash_on_pickup' },
  ...extra,
});
const delivery = (
  status: string,
  extra: Partial<PaidCompletionFacts> = {},
): PaidCompletionFacts => ({
  status,
  deliveryMode: 'delivery',
  paymentStatus: PaymentStatus.PENDING,
  paymentDetails: { method: 'pay_on_delivery' },
  ...extra,
});
const onlineDelivery = (status: string, paymentStatus: string = PaymentStatus.PAID) =>
  delivery(status, {
    paymentProvider: 'konnect',
    paymentDetails: { method: 'online' },
    paymentStatus,
  });

describe('isCompletedAndPaid', () => {
  describe('a pickup: completed at the pickup-code confirmation, paid when PAID', () => {
    it.each(ALL)('%s, paid', status => {
      expect(isCompletedAndPaid(pickup(status), null)).toBe(PICKUP_DONE.includes(status));
    });

    it.each(Object.values(PaymentStatus).filter(p => p !== PaymentStatus.PAID))(
      'picked up but %s: not a successful purchase',
      paymentStatus => {
        expect(isCompletedAndPaid(pickup(OrderStatus.PICKED_UP, { paymentStatus }), null)).toBe(
          false,
        );
        expect(isCompletedAndPaid(pickup(OrderStatus.COMPLETED, { paymentStatus }), null)).toBe(
          false,
        );
      },
    );

    it('a missing deliveryMode is a pickup (orders before the field existed)', () => {
      const { deliveryMode: _ignored, ...legacy } = pickup(OrderStatus.PICKED_UP);
      expect(isCompletedAndPaid(legacy, null)).toBe(true);
    });

    it('DELIVERED is never a pickup completion', () => {
      expect(isCompletedAndPaid(pickup(OrderStatus.DELIVERED), IN_FULL)).toBe(false);
    });
  });

  describe('an online delivery: DELIVERED and its payment verified', () => {
    it.each(ALL)('%s, paid', status => {
      expect(isCompletedAndPaid(onlineDelivery(status), null)).toBe(
        status === OrderStatus.DELIVERED,
      );
    });

    it.each([PaymentStatus.PENDING, PaymentStatus.REFUND_PENDING, PaymentStatus.REFUNDED])(
      'DELIVERED but %s: no',
      paymentStatus => {
        expect(isCompletedAndPaid(onlineDelivery(OrderStatus.DELIVERED, paymentStatus), null)).toBe(
          false,
        );
      },
    );

    it('a door record is never read as its payment', () => {
      expect(
        isCompletedAndPaid(onlineDelivery(OrderStatus.DELIVERED, PaymentStatus.PENDING), IN_FULL),
      ).toBe(false);
    });
  });

  describe('a cash delivery: DELIVERED and collected in full at the door', () => {
    it.each(ALL)('%s, collected in full', status => {
      expect(isCompletedAndPaid(delivery(status), IN_FULL)).toBe(status === OrderStatus.DELIVERED);
    });

    it.each([
      ['no collection record', null],
      ['a collection not recorded yet', { collectedCash: null, shortfall: 0 }],
      ['a short collection', { collectedCash: 10, shortfall: 4 }],
      ['a record with no shortfall field', { collectedCash: 14 }],
    ])('DELIVERED with %s: no', (_label, door) => {
      expect(isCompletedAndPaid(delivery(OrderStatus.DELIVERED), door)).toBe(false);
    });
  });
});

describe('isOnlinePaymentOrder', () => {
  it.each([
    [
      'Konnect, stored online',
      { paymentProvider: 'konnect', paymentDetails: { method: 'online' } },
      true,
    ],
    [
      'Konnect, legacy method',
      { paymentProvider: 'konnect', paymentDetails: { method: 'card' } },
      true,
    ],
    ['online, no provider yet', { paymentDetails: { method: 'online' } }, true],
    ['cash at the counter', { paymentDetails: { method: 'cash_on_pickup' } }, false],
    ['cash at the door', { paymentDetails: { method: 'pay_on_delivery' } }, false],
    ['nothing stored', {}, false],
  ])('%s: %s', (_label, facts, online) => {
    expect(isOnlinePaymentOrder({ status: OrderStatus.RESERVED, ...facts })).toBe(online);
  });
});
