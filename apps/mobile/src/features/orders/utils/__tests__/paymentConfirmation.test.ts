/**
 * What the customer is told about an online payment, for every order status,
 * every way back from the payment page, and either side of the deadline.
 *
 * The expected answers are written out from the owner's rules, not computed:
 * - slow is never failed: an open order is "confirming" or "checking";
 * - "not completed" only when the server closed the order (expired + failed);
 * - closing the page before paying is "not finished", with time to finish.
 */

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';

import {
  CHECK_BACKOFF_MS,
  getPaymentView,
  isPaymentConfirmed,
  isUnpaidClosedOrder,
  nextCheckDelay,
  paymentDeadlineMs,
  paymentMinutesLeft,
} from '../paymentConfirmation';

import type { Order } from '../../types/order.types';
import type { PaymentReturn, PaymentView, PaymentViewContext } from '../paymentConfirmation';

const order = (status: OrderStatus, paymentStatus: PaymentStatus, extra: Partial<Order> = {}) =>
  ({ _id: 'o1', status, paymentStatus, ...extra }) as Order;

const ctx = (
  returnKind: PaymentReturn | null,
  settled = true,
  windowPassed = false,
): PaymentViewContext => ({ returnKind, settled, windowPassed });

const RETURNS: readonly (PaymentReturn | null)[] = [null, 'success', 'failed', 'closed'];

describe('getPaymentView - order waiting for payment', () => {
  const pending = order(OrderStatus.PENDING_PAYMENT, PaymentStatus.PENDING);

  it.each<[PaymentReturn | null, boolean, boolean, PaymentView]>([
    // No return yet: pay, or - once the window passed - we are still confirming.
    [null, false, false, 'awaiting'],
    [null, true, false, 'awaiting'],
    [null, false, true, 'checking'],
    [null, true, true, 'checking'],
    // Back from the success or fail page: confirming, however long it takes.
    ['success', false, false, 'confirming'],
    ['success', true, false, 'confirming'],
    ['success', true, true, 'confirming'],
    ['failed', false, false, 'confirming'],
    ['failed', true, false, 'confirming'],
    ['failed', true, true, 'confirming'],
    // Closed the page: confirming until the first answer, then "not finished"
    // while there is time, and still confirming once there is none.
    ['closed', false, false, 'confirming'],
    ['closed', false, true, 'confirming'],
    ['closed', true, false, 'notFinished'],
    ['closed', true, true, 'checking'],
  ])('return %s, settled %s, window passed %s -> %s', (kind, settled, passed, expected) => {
    expect(getPaymentView(pending, ctx(kind, settled, passed))).toBe(expected);
  });
});

describe('getPaymentView - order closed unpaid by the server (expired + failed)', () => {
  const closed = order(OrderStatus.EXPIRED, PaymentStatus.FAILED);

  it.each<[PaymentReturn | null, PaymentView]>([
    ['failed', 'failed'],
    ['success', 'expired'],
    ['closed', 'expired'],
    [null, 'expired'],
  ])('return %s -> %s', (kind, expected) => {
    expect(getPaymentView(closed, ctx(kind))).toBe(expected);
    expect(getPaymentView(closed, ctx(kind, false, true))).toBe(expected);
  });
});

describe('getPaymentView - every other order says nothing about payment', () => {
  const others = Object.values(OrderStatus).filter(s => s !== OrderStatus.PENDING_PAYMENT);

  it.each(others)('%s, paid', status => {
    for (const kind of RETURNS) {
      expect(getPaymentView(order(status, PaymentStatus.PAID), ctx(kind))).toBe('none');
    }
  });

  it.each(others.filter(s => s !== OrderStatus.EXPIRED))('%s, payment failed', status => {
    for (const kind of RETURNS) {
      expect(getPaymentView(order(status, PaymentStatus.FAILED), ctx(kind))).toBe('none');
    }
  });

  it('an expired cash order (payment pending) keeps the pickup copy, not the payment one', () => {
    expect(getPaymentView(order(OrderStatus.EXPIRED, PaymentStatus.PENDING), ctx(null))).toBe(
      'none',
    );
  });

  it('no order yet', () => {
    expect(getPaymentView(undefined, ctx('success'))).toBe('none');
  });
});

describe('isPaymentConfirmed', () => {
  it.each([
    [OrderStatus.RESERVED, PaymentStatus.PAID, true],
    [OrderStatus.CONFIRMED, PaymentStatus.PAID, true],
    [OrderStatus.PENDING_PAYMENT, PaymentStatus.PAID, false],
    [OrderStatus.PENDING_PAYMENT, PaymentStatus.PENDING, false],
    [OrderStatus.EXPIRED, PaymentStatus.FAILED, false],
    [OrderStatus.RESERVED, PaymentStatus.PENDING, false],
  ])('%s / %s -> %s', (status, paymentStatus, expected) => {
    expect(isPaymentConfirmed(order(status, paymentStatus))).toBe(expected);
  });

  it('no order', () => expect(isPaymentConfirmed(undefined)).toBe(false));
});

describe('isUnpaidClosedOrder', () => {
  it('expired + failed is closed unpaid', () => {
    expect(isUnpaidClosedOrder(order(OrderStatus.EXPIRED, PaymentStatus.FAILED))).toBe(true);
  });
  it.each([
    [OrderStatus.EXPIRED, PaymentStatus.PAID],
    [OrderStatus.EXPIRED, PaymentStatus.PENDING],
    [OrderStatus.CANCELLED, PaymentStatus.FAILED],
    [OrderStatus.PENDING_PAYMENT, PaymentStatus.FAILED],
  ])('%s / %s is not', (status, paymentStatus) => {
    expect(isUnpaidClosedOrder(order(status, paymentStatus))).toBe(false);
  });
});

describe('payment deadline', () => {
  const T = Date.parse('2026-10-22T10:00:00.000Z');

  it('reads paymentExpiresAt, and nothing from a missing or unparseable one', () => {
    const base = order(OrderStatus.PENDING_PAYMENT, PaymentStatus.PENDING);
    expect(paymentDeadlineMs({ ...base, paymentExpiresAt: new Date(T).toISOString() })).toBe(T);
    expect(paymentDeadlineMs(base)).toBeNull();
    expect(paymentDeadlineMs({ ...base, paymentExpiresAt: 'soon' })).toBeNull();
    expect(paymentDeadlineMs(undefined)).toBeNull();
  });

  it.each([
    [T - 10 * 60000, 10],
    [T - 9.5 * 60000, 10],
    [T - 61000, 2],
    [T - 60000, 1],
    [T - 1, 1],
    [T, null],
    [T + 1, null],
  ])('now %d -> %s minutes left', (now, expected) => {
    expect(paymentMinutesLeft(T, now)).toBe(expected);
  });

  it('no deadline, no minutes', () => expect(paymentMinutesLeft(null, T)).toBeNull());
});

describe('check backoff', () => {
  it('is 1 s, 1 s, 2 s, 2 s, 3 s, then every 5 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 50].map(nextCheckDelay)).toEqual([
      1000, 1000, 2000, 2000, 3000, 5000, 5000, 5000,
    ]);
  });

  it('stays within the server limit of 30 checks a minute', () => {
    // Worst case: every answer is instant, so the delays alone set the pace.
    let elapsed = 0;
    let checks = 1; // the first one runs at once
    for (let attempt = 0; elapsed + nextCheckDelay(attempt) <= 60000; attempt += 1) {
      elapsed += nextCheckDelay(attempt);
      checks += 1;
    }
    expect(checks).toBeLessThanOrEqual(30);
    expect(CHECK_BACKOFF_MS.at(-1)).toBe(5000);
  });

  it('a negative attempt is treated as the first', () => {
    expect(nextCheckDelay(-3)).toBe(1000);
  });
});
