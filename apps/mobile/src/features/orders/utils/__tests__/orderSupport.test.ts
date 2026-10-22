/**
 * What OrderDetails offers (cancel, report) for every order status, both
 * delivery modes, both ways of paying, and either side of each deadline.
 *
 * The rules themselves are `@foodwaste/shared`'s and tested there; this pins
 * that the screen's state is built from them and nothing else: an order the
 * shared rule refuses never gets a button here, across the whole enum, so a
 * status added later is decided by the shared rule, not by a forgotten branch.
 */

import {
  availableOrderIssueReasons,
  canCancelPaidOrder,
  ONLINE_CANCEL_WINDOW_MS,
  ORDER_ISSUE_REPORT_WINDOW_MS,
  OrderIssueReason,
  OrderStatus,
  PaymentStatus,
} from '@foodwaste/shared';

import { getOrderSupportState, minutesLeft, nextSupportChange, NO_SUPPORT } from '../orderSupport';

import type { Order } from '../../types/order.types';

/** The fields the rules read; the rest of an Order is irrelevant here. */
const makeOrder = (overrides: Partial<Order>): Order =>
  ({
    _id: 'order-1',
    orderNumber: 'ORD-1',
    status: OrderStatus.CONFIRMED,
    paymentStatus: PaymentStatus.PENDING,
    deliveryMode: 'pickup',
    pickupDetails: {
      timeSlot: { startTime: '09:00', endTime: '18:00' },
      scheduledDate: '',
      qrCode: '',
    },
    ...overrides,
  }) as Order;

const NOW = new Date('2026-10-21T12:00:00.000Z');
const MIN = 60 * 1000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

/** Paid online 10 minutes ago, picked up 1 hour ago, expiring in 2 hours. */
const order = (overrides: Partial<Order>): Order =>
  makeOrder({
    paymentProvider: 'konnect',
    paymentStatus: PaymentStatus.PAID,
    paidAt: at(-10 * MIN),
    pickedUpAt: at(-60 * MIN),
    deliveredAt: at(-60 * MIN),
    expiresAt: at(120 * MIN),
    ...overrides,
  });

const ALL_STATUSES = Object.values(OrderStatus);
const MODES = ['pickup', 'delivery'] as const;
const PROVIDERS = [
  ['konnect', PaymentStatus.PAID],
  ['cash', PaymentStatus.PENDING],
] as const;

describe.each(MODES)('%s order', deliveryMode => {
  describe.each(PROVIDERS)('paid by %s', (paymentProvider, paymentStatus) => {
    it.each(ALL_STATUSES)('%s: offers exactly what the shared rules allow', status => {
      const o = order({ status, deliveryMode, paymentProvider, paymentStatus });
      const state = getOrderSupportState(o, NOW);

      expect(state.cancelDeadline !== null).toBe(canCancelPaidOrder(o, NOW));
      expect([...state.issueReasons]).toEqual(availableOrderIssueReasons(o, NOW));
      expect(state.reportDeadline !== null).toBe(state.issueReasons.length > 0);
    });
  });
});

describe('the cancel window', () => {
  it.each([OrderStatus.RESERVED, OrderStatus.CONFIRMED])(
    'is open for a %s pickup order paid online 10 minutes ago',
    status => {
      const state = getOrderSupportState(order({ status }), NOW);
      expect(state.cancelDeadline?.toISOString()).toBe(at(-10 * MIN + ONLINE_CANCEL_WINDOW_MS));
    },
  );

  it('closes exactly at the deadline, not a millisecond later', () => {
    const o = order({ status: OrderStatus.CONFIRMED, paidAt: at(-ONLINE_CANCEL_WINDOW_MS + 1) });
    expect(getOrderSupportState(o, NOW).cancelDeadline).not.toBeNull();

    const closed = order({ status: OrderStatus.CONFIRMED, paidAt: at(-ONLINE_CANCEL_WINDOW_MS) });
    expect(getOrderSupportState(closed, NOW).cancelDeadline).toBeNull();
  });

  it('is never open for a cash order', () => {
    const o = order({
      status: OrderStatus.CONFIRMED,
      paymentProvider: 'cash',
      paymentStatus: PaymentStatus.PENDING,
    });
    expect(getOrderSupportState(o, NOW).cancelDeadline).toBeNull();
  });

  it('is never open for an order paid before paidAt was recorded', () => {
    const o = order({ status: OrderStatus.CONFIRMED, paidAt: undefined as unknown as string });
    expect(getOrderSupportState(o, NOW).cancelDeadline).toBeNull();
  });

  it('is never open for an unparseable paidAt', () => {
    const o = order({ status: OrderStatus.CONFIRMED, paidAt: 'not a date' });
    expect(getOrderSupportState(o, NOW).cancelDeadline).toBeNull();
  });
});

describe('the report window', () => {
  it('offers the received-bag reasons for a picked-up order, until 24 h after pickup', () => {
    const o = order({ status: OrderStatus.PICKED_UP });
    const state = getOrderSupportState(o, NOW);
    expect(state.issueReasons).toEqual([
      OrderIssueReason.NOT_AS_DESCRIBED,
      OrderIssueReason.WRONG_OR_MISSING_ITEMS,
      OrderIssueReason.FOOD_SAFETY,
      OrderIssueReason.OTHER,
    ]);
    expect(state.reportDeadline?.toISOString()).toBe(at(-60 * MIN + ORDER_ISSUE_REPORT_WINDOW_MS));
  });

  it('offers "shop closed" for an expired pickup order', () => {
    const o = order({ status: OrderStatus.EXPIRED, expiresAt: at(-60 * MIN) });
    expect(getOrderSupportState(o, NOW).issueReasons).toEqual([
      OrderIssueReason.SHOP_CLOSED,
      OrderIssueReason.OTHER,
    ]);
  });

  it('offers nothing once 24 h have passed', () => {
    const o = order({
      status: OrderStatus.PICKED_UP,
      pickedUpAt: at(-ORDER_ISSUE_REPORT_WINDOW_MS),
      deliveredAt: undefined as unknown as string,
    });
    const state = getOrderSupportState(o, NOW);
    expect(state.issueReasons).toEqual([]);
    expect(state.reportDeadline).toBeNull();
  });

  it('returns the same empty list every time, so memoised children keep their props', () => {
    const o = order({ status: OrderStatus.CANCELLED });
    expect(getOrderSupportState(o, NOW).issueReasons).toBe(
      getOrderSupportState(o, NOW).issueReasons,
    );
  });
});

describe('minutesLeft', () => {
  it.each([
    [30 * MIN, 30],
    [29 * MIN + 1, 30],
    [29 * MIN, 29],
    [61 * 1000, 2],
    [60 * 1000, 1],
    [1, 1],
    [0, 1],
  ])('%i ms before the deadline shows %i', (remaining, expected) => {
    expect(minutesLeft(new Date(NOW.getTime() + remaining), NOW)).toBe(expected);
  });
});

describe('nextSupportChange', () => {
  it('is the earlier of the two deadlines', () => {
    const cancelDeadline = new Date(NOW.getTime() + 5 * MIN);
    const reportDeadline = new Date(NOW.getTime() + 60 * MIN);
    expect(
      nextSupportChange({ cancelDeadline, reportDeadline, issueReasons: [], issueMayExist: false }),
    ).toBe(cancelDeadline.getTime());
  });

  it('is the report deadline when no cancel window is open', () => {
    const reportDeadline = new Date(NOW.getTime() + 60 * MIN);
    expect(
      nextSupportChange({
        cancelDeadline: null,
        reportDeadline,
        issueReasons: [],
        issueMayExist: false,
      }),
    ).toBe(reportDeadline.getTime());
  });

  it('is null when nothing can change on its own', () => {
    expect(
      nextSupportChange({
        cancelDeadline: null,
        reportDeadline: null,
        issueReasons: [],
        issueMayExist: false,
      }),
    ).toBeNull();
  });
});

/**
 * Whether OrderDetails looks a report up. Written out by hand from the owner's
 * rules: a received bag (any mode), or a pickup order never collected. Checked
 * inside the window and a day after it closed: a report sent stays visible.
 */
describe('whether a report can exist (the lookup on OrderDetails)', () => {
  const RECEIVED = [OrderStatus.PICKED_UP, OrderStatus.COMPLETED, OrderStatus.DELIVERED];
  // A report can predate either: the shop was closed and the order was then
  // cancelled, or support accepted the report and refunded the bag.
  const ENDED = [OrderStatus.CANCELLED, OrderStatus.REFUNDED];
  const MAY_EXIST = {
    pickup: [
      ...RECEIVED,
      ...ENDED,
      OrderStatus.RESERVED,
      OrderStatus.CONFIRMED,
      OrderStatus.READY_FOR_PICKUP,
      OrderStatus.EXPIRED,
    ],
    delivery: [...RECEIVED, ...ENDED],
  } as const;

  describe.each(MODES)('%s order', deliveryMode => {
    it.each(ALL_STATUSES)('%s: inside the window and a day after it', status => {
      const expected = (MAY_EXIST[deliveryMode] as readonly OrderStatus[]).includes(status);
      const open = order({ status, deliveryMode });
      const dayLater = order({
        status,
        deliveryMode,
        pickedUpAt: at(-ORDER_ISSUE_REPORT_WINDOW_MS - 24 * 60 * MIN),
        deliveredAt: at(-ORDER_ISSUE_REPORT_WINDOW_MS - 24 * 60 * MIN),
        expiresAt: at(-ORDER_ISSUE_REPORT_WINDOW_MS - 24 * 60 * MIN),
      });

      expect(getOrderSupportState(open, NOW).issueMayExist).toBe(expected);
      const closed = getOrderSupportState(dayLater, NOW);
      expect(closed.issueReasons).toEqual([]);
      expect(closed.issueMayExist).toBe(expected);
    });
  });

  it('is false when the anchor time is missing (the server refuses those too)', () => {
    const o = order({
      status: OrderStatus.PICKED_UP,
      pickedUpAt: undefined as unknown as string,
      deliveredAt: undefined as unknown as string,
    });
    expect(getOrderSupportState(o, NOW).issueMayExist).toBe(false);
  });

  it('offers and looks up nothing while the order is still loading', () => {
    expect(getOrderSupportState(undefined, NOW)).toBe(NO_SUPPORT);
    expect(NO_SUPPORT).toEqual({
      cancelDeadline: null,
      issueReasons: [],
      reportDeadline: null,
      issueMayExist: false,
    });
  });
});
