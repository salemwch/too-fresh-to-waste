import {
  ONLINE_CANCEL_WINDOW_MS,
  ORDER_CANCEL_ERROR_CODES,
  ORDER_ISSUE_ERROR_CODES,
  ORDER_ISSUE_REPORT_WINDOW_MS,
} from '../../constants/order-issue.constants';
import { OrderIssueReason } from '../../enums/order-issue.enum';
import { OrderStatus, PaymentStatus } from '../../enums/order.enum';
import {
  availableOrderIssueReasons,
  canCancelPaidOrder,
  checkOrderIssueEligibility,
  isOrderIssuePhotoRequired,
  paidCancelDeadline,
  type OrderRuleFacts,
} from '../order-issue.utils';

/**
 * The cancel window and the issue-report window (owner decision 2026-10-21).
 * The backend enforces these and the mobile app shows buttons from them, so a
 * mistake here is a mistake in both places at once.
 */

const PAID_AT = new Date('2026-10-21T10:00:00.000Z');
const at = (ms: number) => new Date(PAID_AT.getTime() + ms);

const paidOnline = (over: Partial<OrderRuleFacts> = {}): OrderRuleFacts => ({
  status: OrderStatus.RESERVED,
  paymentStatus: PaymentStatus.PAID,
  paymentProvider: 'konnect',
  deliveryMode: 'pickup',
  paidAt: PAID_AT.toISOString(),
  ...over,
});

describe('cancelling an order paid online', () => {
  it('is allowed for 30 minutes after the payment and closed at 30 minutes exactly', () => {
    const order = paidOnline();
    expect(canCancelPaidOrder(order, at(0))).toBe(true);
    expect(canCancelPaidOrder(order, at(ONLINE_CANCEL_WINDOW_MS - 1))).toBe(true);
    expect(canCancelPaidOrder(order, at(ONLINE_CANCEL_WINDOW_MS))).toBe(false);
    expect(paidCancelDeadline(order)).toEqual(at(ONLINE_CANCEL_WINDOW_MS));
  });

  it('accepts the payment time as a Date as well as a string (backend documents)', () => {
    expect(canCancelPaidOrder(paidOnline({ paidAt: PAID_AT }), at(1000))).toBe(true);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['unparseable', 'not-a-date'],
  ])(
    'is never open when the payment time is %s (orders paid before paidAt existed)',
    (_, paidAt) => {
      expect(paidCancelDeadline(paidOnline({ paidAt }))).toBeNull();
      expect(canCancelPaidOrder(paidOnline({ paidAt }), at(1000))).toBe(false);
    },
  );

  it.each([
    ['cash', { paymentProvider: 'cash' }],
    ['no provider', { paymentProvider: undefined }],
    ['online but not paid', { paymentStatus: PaymentStatus.PENDING }],
    ['online, refund already pending', { paymentStatus: PaymentStatus.REFUND_PENDING }],
  ])('does not apply to an order that is %s', (_, over) => {
    expect(paidCancelDeadline(paidOnline(over as Partial<OrderRuleFacts>))).toBeNull();
  });

  describe.each(Object.values(OrderStatus))('status %s', status => {
    const pickupOpen = status === OrderStatus.RESERVED || status === OrderStatus.CONFIRMED;
    const deliveryOpen = status === OrderStatus.CONFIRMED;

    it(`pickup: ${pickupOpen ? 'can' : 'cannot'} be cancelled inside the window`, () => {
      expect(canCancelPaidOrder(paidOnline({ status }), at(1000))).toBe(pickupOpen);
    });

    it(`delivery: ${deliveryOpen ? 'can' : 'cannot'} be cancelled inside the window`, () => {
      expect(canCancelPaidOrder(paidOnline({ status, deliveryMode: 'delivery' }), at(1000))).toBe(
        deliveryOpen,
      );
    });
  });
});

describe('reporting an issue', () => {
  const PICKED_UP_AT = new Date('2026-10-21T18:00:00.000Z');
  const after = (ms: number) => new Date(PICKED_UP_AT.getTime() + ms);
  const received = (over: Partial<OrderRuleFacts> = {}): OrderRuleFacts => ({
    status: OrderStatus.PICKED_UP,
    paymentProvider: 'cash',
    deliveryMode: 'pickup',
    pickedUpAt: PICKED_UP_AT.toISOString(),
    ...over,
  });
  const notCollected = (over: Partial<OrderRuleFacts> = {}): OrderRuleFacts => ({
    status: OrderStatus.EXPIRED,
    paymentProvider: 'cash',
    deliveryMode: 'pickup',
    expiresAt: PICKED_UP_AT.toISOString(),
    ...over,
  });

  it('is open for 24 hours after the pickup and closed at 24 hours exactly', () => {
    const order = received();
    const reason = OrderIssueReason.NOT_AS_DESCRIBED;
    expect(checkOrderIssueEligibility(order, reason, after(0))).toEqual({
      eligible: true,
      deadline: after(ORDER_ISSUE_REPORT_WINDOW_MS),
    });
    expect(
      checkOrderIssueEligibility(order, reason, after(ORDER_ISSUE_REPORT_WINDOW_MS - 1)).eligible,
    ).toBe(true);
    expect(checkOrderIssueEligibility(order, reason, after(ORDER_ISSUE_REPORT_WINDOW_MS))).toEqual({
      eligible: false,
      code: 'ORDER_ISSUE_WINDOW_CLOSED',
    });
  });

  it('runs the window from the delivery for a delivered order', () => {
    const order = received({
      status: OrderStatus.DELIVERED,
      deliveryMode: 'delivery',
      pickedUpAt: undefined,
      deliveredAt: PICKED_UP_AT,
    });
    expect(
      checkOrderIssueEligibility(order, OrderIssueReason.FOOD_SAFETY, after(1000)).eligible,
    ).toBe(true);
  });

  it('falls back to the pickup code time, then completion, for older orders', () => {
    const viaCode = received({
      pickedUpAt: undefined,
      pickupDetails: { actualPickupTime: PICKED_UP_AT.toISOString() },
    });
    const viaCompletion = received({
      status: OrderStatus.COMPLETED,
      pickedUpAt: undefined,
      completedAt: PICKED_UP_AT.toISOString(),
    });
    for (const order of [viaCode, viaCompletion]) {
      expect(checkOrderIssueEligibility(order, OrderIssueReason.OTHER, after(1000)).eligible).toBe(
        true,
      );
    }
  });

  it('is not eligible, rather than open-ended, when no pickup time can be parsed', () => {
    const order = received({ pickedUpAt: 'garbage' });
    expect(checkOrderIssueEligibility(order, OrderIssueReason.OTHER, after(1000))).toEqual({
      eligible: false,
      code: 'ORDER_ISSUE_NOT_ELIGIBLE',
    });
  });

  it('lets a consumer who never got the bag report a closed shop, 24 hours from expiry', () => {
    const order = notCollected();
    expect(availableOrderIssueReasons(order, after(1000))).toEqual([
      OrderIssueReason.SHOP_CLOSED,
      OrderIssueReason.OTHER,
    ]);
    expect(
      checkOrderIssueEligibility(
        order,
        OrderIssueReason.SHOP_CLOSED,
        after(ORDER_ISSUE_REPORT_WINDOW_MS),
      ).eligible,
    ).toBe(false);
  });

  it('offers the contents reasons, not "shop closed", once the bag was received', () => {
    expect(availableOrderIssueReasons(received(), after(1000))).toEqual([
      OrderIssueReason.NOT_AS_DESCRIBED,
      OrderIssueReason.WRONG_OR_MISSING_ITEMS,
      OrderIssueReason.FOOD_SAFETY,
      OrderIssueReason.OTHER,
    ]);
  });

  describe.each(Object.values(OrderStatus))('status %s', status => {
    const receivedSet: string[] = [
      OrderStatus.PICKED_UP,
      OrderStatus.COMPLETED,
      OrderStatus.DELIVERED,
    ];
    const notCollectedSet: string[] = [
      OrderStatus.RESERVED,
      OrderStatus.CONFIRMED,
      OrderStatus.READY_FOR_PICKUP,
      OrderStatus.EXPIRED,
    ];

    it('pickup: offers exactly the reasons its state allows', () => {
      const order: OrderRuleFacts = {
        status,
        deliveryMode: 'pickup',
        pickedUpAt: PICKED_UP_AT,
        expiresAt: PICKED_UP_AT,
      };
      const reasons = availableOrderIssueReasons(order, after(1000));
      if (receivedSet.includes(status)) {
        expect(reasons).not.toContain(OrderIssueReason.SHOP_CLOSED);
        expect(reasons).toContain(OrderIssueReason.FOOD_SAFETY);
      } else if (notCollectedSet.includes(status)) {
        expect(reasons).toEqual([OrderIssueReason.SHOP_CLOSED, OrderIssueReason.OTHER]);
      } else {
        // pending, pending_payment, cancelled, refunded, and the delivery-only states
        expect(reasons).toEqual([]);
      }
    });

    it('delivery: never offers "shop closed"', () => {
      const order: OrderRuleFacts = {
        status,
        deliveryMode: 'delivery',
        deliveredAt: PICKED_UP_AT,
        expiresAt: PICKED_UP_AT,
      };
      expect(availableOrderIssueReasons(order, after(1000))).not.toContain(
        OrderIssueReason.SHOP_CLOSED,
      );
    });
  });

  it.each(Object.values(OrderIssueReason))('photo requirement for %s', reason => {
    const required =
      reason === OrderIssueReason.NOT_AS_DESCRIBED || reason === OrderIssueReason.FOOD_SAFETY;
    expect(isOrderIssuePhotoRequired(reason)).toBe(required);
  });
});

describe('the error codes clients translate', () => {
  it('lists every code the eligibility rule can refuse with', () => {
    const order: OrderRuleFacts = {
      status: OrderStatus.PICKED_UP,
      pickedUpAt: PAID_AT.toISOString(),
    };
    const refusals = [
      checkOrderIssueEligibility(order, OrderIssueReason.SHOP_CLOSED, at(1000)),
      checkOrderIssueEligibility(order, OrderIssueReason.OTHER, at(ORDER_ISSUE_REPORT_WINDOW_MS)),
    ];
    const codes = refusals.map(r => (r.eligible ? null : r.code));
    expect(codes).toEqual(['ORDER_ISSUE_NOT_ELIGIBLE', 'ORDER_ISSUE_WINDOW_CLOSED']);
    for (const code of codes) expect(ORDER_ISSUE_ERROR_CODES).toContain(code);
  });

  it.each([
    ['report', ORDER_ISSUE_ERROR_CODES],
    ['cancel', ORDER_CANCEL_ERROR_CODES],
  ] as const)('%s codes are unique, frozen and non-empty', (_label, codes) => {
    expect(codes.length).toBeGreaterThan(0);
    expect(new Set(codes).size).toBe(codes.length);
    expect(Object.isFrozen(codes)).toBe(true);
  });

  it('keeps the two lists apart, so a client maps each code once', () => {
    const report: readonly string[] = ORDER_ISSUE_ERROR_CODES;
    for (const code of ORDER_CANCEL_ERROR_CODES) expect(report).not.toContain(code);
  });
});

describe('without an explicit time, the rules use the current clock', () => {
  // The apps call these without `now`; the default has to be the real time,
  // not a time captured once when the module loaded.
  afterEach(() => {
    jest.useRealTimers();
  });

  const pickedUp = (): OrderRuleFacts => ({
    status: OrderStatus.PICKED_UP,
    paymentStatus: PaymentStatus.PAID,
    paymentProvider: 'cash',
    deliveryMode: 'pickup',
    pickedUpAt: PAID_AT.toISOString(),
  });

  it('opens and closes the paid-order cancel window on the clock', () => {
    jest.useFakeTimers().setSystemTime(at(ONLINE_CANCEL_WINDOW_MS - 1));
    expect(canCancelPaidOrder(paidOnline())).toBe(true);

    jest.setSystemTime(at(ONLINE_CANCEL_WINDOW_MS));
    expect(canCancelPaidOrder(paidOnline())).toBe(false);
  });

  it('opens and closes the issue-report window on the clock', () => {
    jest.useFakeTimers().setSystemTime(at(ORDER_ISSUE_REPORT_WINDOW_MS - 1));
    expect(checkOrderIssueEligibility(pickedUp(), OrderIssueReason.FOOD_SAFETY).eligible).toBe(
      true,
    );
    expect(availableOrderIssueReasons(pickedUp())).toContain(OrderIssueReason.FOOD_SAFETY);

    jest.setSystemTime(at(ORDER_ISSUE_REPORT_WINDOW_MS));
    expect(checkOrderIssueEligibility(pickedUp(), OrderIssueReason.FOOD_SAFETY)).toEqual({
      eligible: false,
      code: 'ORDER_ISSUE_WINDOW_CLOSED',
    });
    expect(availableOrderIssueReasons(pickedUp())).toEqual([]);
  });
});
