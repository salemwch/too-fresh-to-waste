/**
 * `isCompletedAndPaid` (owner ruling R2, 2026-10-31): a successful purchase
 * is an order completed AND paid. Driven over every order status, for each
 * fulfilment and payment way, so a status added later is decided here, not
 * in production: only the completion statuses of its own chain count, and
 * only when paid. A delivery reads PAID whichever way it was paid: a driver
 * always collects the full amount, and delivered = paid (owner, 2026-11-04).
 */
import { OrderStatus, PaymentStatus } from '@foodwaste/shared';

import {
  isCompletedAndPaid,
  isOnlinePaymentOrder,
  type PaidCompletionFacts,
} from '../utils/completed-and-paid.util';

const ALL = Object.values(OrderStatus);
const PICKUP_DONE: string[] = [OrderStatus.PICKED_UP, OrderStatus.COMPLETED];
const NOT_PAID = Object.values(PaymentStatus).filter(p => p !== PaymentStatus.PAID);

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
const onlineDelivery = (status: string, extra: Partial<PaidCompletionFacts> = {}) =>
  delivery(status, {
    paymentProvider: 'konnect',
    paymentDetails: { method: 'online' },
    ...extra,
  });

describe('isCompletedAndPaid', () => {
  describe('a pickup: completed at the pickup-code confirmation, paid when PAID', () => {
    it.each(ALL)('%s, paid', status => {
      expect(isCompletedAndPaid(pickup(status))).toBe(PICKUP_DONE.includes(status));
    });

    it.each(NOT_PAID)('picked up but %s: not a successful purchase', paymentStatus => {
      expect(isCompletedAndPaid(pickup(OrderStatus.PICKED_UP, { paymentStatus }))).toBe(false);
      expect(isCompletedAndPaid(pickup(OrderStatus.COMPLETED, { paymentStatus }))).toBe(false);
    });

    it('a missing deliveryMode is a pickup (orders before the field existed)', () => {
      const { deliveryMode: _ignored, ...legacy } = pickup(OrderStatus.PICKED_UP);
      expect(isCompletedAndPaid(legacy)).toBe(true);
    });

    it('DELIVERED is never a pickup completion', () => {
      expect(isCompletedAndPaid(pickup(OrderStatus.DELIVERED))).toBe(false);
    });
  });

  describe.each([
    ['cash at the door', delivery],
    ['paid online', onlineDelivery],
  ])('a delivery, %s: DELIVERED and PAID, the same rule either way', (_label, order) => {
    it.each(ALL)('%s, paid', status => {
      expect(isCompletedAndPaid(order(status, { paymentStatus: PaymentStatus.PAID }))).toBe(
        status === OrderStatus.DELIVERED,
      );
    });

    it.each(NOT_PAID)('DELIVERED but %s: no', paymentStatus => {
      expect(isCompletedAndPaid(order(OrderStatus.DELIVERED, { paymentStatus }))).toBe(false);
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
