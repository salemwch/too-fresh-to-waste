/**
 * Order status helpers.
 *
 * The exhaustiveness test is the important one. The map covered ten of the
 * thirteen statuses and fell back to `labelKey: order.status`, so the three
 * delivery statuses would have rendered the raw enum value ("driver_assigned")
 * into the badge. Nothing caught it, because nothing asserted that every status
 * resolves to a real translation key.
 */

import { OrderStatus } from '@foodwaste/shared';

import en from '@/i18n/locales/en.json';

import {
  canConfirmPickup,
  canReviewOrder,
  getEstablishmentId,
  getPickupErrorKey,
  getStatusBadge,
  isDeliveryCodeLocked,
  isOrderExpired,
  orderRefetchIntervalMs,
  receivedConfirmationKey,
  visibleDeliveryCode,
} from '../orderStatus';

import { recordServerTime, resetServerClock } from '@/services/serverClock';

const ALL_STATUSES = Object.values(OrderStatus);

describe('getStatusBadge', () => {
  // THE REGRESSION GUARD. Add a status to the shared enum without a badge and
  // this fails, instead of shipping snake_case to the user.
  it('resolves every OrderStatus to a translation key', () => {
    const raw = ALL_STATUSES.filter(status => !getStatusBadge(status).labelKey.includes('.'));

    expect(raw).toEqual([]);
  });

  it('has a real English translation behind every key', () => {
    const missing = ALL_STATUSES.filter(status => {
      const key = getStatusBadge(status).labelKey.replace('orders.', '');
      return (en.orders as Record<string, string>)[key] == null;
    });

    expect(missing).toEqual([]);
  });

  it.each([
    [OrderStatus.PENDING, 'warning'],
    [OrderStatus.PENDING_PAYMENT, 'warning'],
    [OrderStatus.RESERVED, 'info'],
    [OrderStatus.READY_FOR_PICKUP, 'success'],
    [OrderStatus.COMPLETED, 'success'],
    [OrderStatus.CANCELLED, 'error'],
    [OrderStatus.EXPIRED, 'error'],
    [OrderStatus.REFUNDED, 'neutral'],
  ])('maps %s to the %s variant', (status, variant) => {
    expect(getStatusBadge(status).variant).toBe(variant);
  });

  describe('unknown statuses', () => {
    // A newer backend, or a value outside the enum entirely.
    it('never echoes the raw value back as a label', () => {
      expect(getStatusBadge('some_future_status').labelKey).toBe('orders.statusUnknown');
    });

    it.each(['', 'UNKNOWN', 'null', 'undefined'])('falls back safely for %p', status => {
      const badge = getStatusBadge(status);

      expect(badge.labelKey).toBe('orders.statusUnknown');
      expect(badge.variant).toBe('neutral');
    });
  });
});

describe('canConfirmPickup', () => {
  /*
   * Written out by hand, not derived from the code under test. A delivery
   * order is handed over by the driver at the door, never at the counter: a
   * customer who confirmed one with the shop's code closed it as PICKED_UP
   * and skipped the driver's delivery (cash, ledger). An order with no
   * deliveryMode predates delivery and is a pickup (the schema default).
   */
  const PICKUP_CONFIRMABLE: readonly OrderStatus[] = [
    OrderStatus.RESERVED,
    OrderStatus.CONFIRMED,
    OrderStatus.READY_FOR_PICKUP,
  ];
  const MODES = [
    ['pickup', 'pickup', PICKUP_CONFIRMABLE],
    ['no deliveryMode (legacy pickup)', undefined, PICKUP_CONFIRMABLE],
    ['delivery', 'delivery', []],
  ] as const;

  describe.each(MODES)('a %s order', (_label, deliveryMode, confirmable) => {
    it.each(ALL_STATUSES)('%s', status => {
      expect(canConfirmPickup(status, deliveryMode)).toBe(
        (confirmable as readonly OrderStatus[]).includes(status),
      );
    });

    it('rejects an unrecognised status', () => {
      expect(canConfirmPickup('some_future_status', deliveryMode)).toBe(false);
    });
  });
});

/**
 * The "received" card: the order reached the customer, at the counter or at
 * the door, and each says so in its own words. Written per status by hand and
 * keyed by the whole enum, so a status added later fails here until decided.
 */
describe('receivedConfirmationKey', () => {
  const EXPECTED: Record<OrderStatus, string | null> = {
    [OrderStatus.PENDING]: null,
    [OrderStatus.PENDING_PAYMENT]: null,
    [OrderStatus.RESERVED]: null,
    [OrderStatus.CONFIRMED]: null,
    [OrderStatus.READY_FOR_PICKUP]: null,
    [OrderStatus.PICKED_UP]: 'orders.pickupConfirmed',
    [OrderStatus.COMPLETED]: 'orders.pickupConfirmed',
    [OrderStatus.DRIVER_ASSIGNED]: null,
    [OrderStatus.OUT_FOR_DELIVERY]: null,
    [OrderStatus.DELIVERED]: 'orders.orderDelivered',
    [OrderStatus.CANCELLED]: null,
    [OrderStatus.EXPIRED]: null,
    [OrderStatus.REFUNDED]: null,
  };

  it.each(ALL_STATUSES)('%s', status => {
    expect(receivedConfirmationKey(status)).toBe(EXPECTED[status]);
  });

  it('shows nothing for a status this build does not know', () => {
    expect(receivedConfirmationKey('some_future_status')).toBeNull();
  });
});

/**
 * The consumer's delivery code: shown from creation until the food reaches
 * them, on a delivery order only, and only when the server sent one. A pickup
 * order never carries it (the merchant holds the pickup code), and an older API
 * response without the field shows no card rather than a blank one.
 */
describe('visibleDeliveryCode', () => {
  const SHOWN: readonly OrderStatus[] = [
    OrderStatus.PENDING,
    OrderStatus.CONFIRMED,
    OrderStatus.DRIVER_ASSIGNED,
    OrderStatus.OUT_FOR_DELIVERY,
  ];

  describe('a delivery order with its code', () => {
    it.each(ALL_STATUSES)('%s', status => {
      expect(visibleDeliveryCode({ status, deliveryMode: 'delivery', deliveryCode: '0427' })).toBe(
        SHOWN.includes(status) ? '0427' : null,
      );
    });
  });

  describe.each([
    ['a pickup order', 'pickup'],
    ['an order with no deliveryMode (legacy pickup)', undefined],
  ] as const)('%s, even carrying a code', (_label, deliveryMode) => {
    it.each(ALL_STATUSES)('%s', status => {
      expect(visibleDeliveryCode({ status, deliveryMode, deliveryCode: '0427' })).toBeNull();
    });
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
  ])('shows nothing when the code is %s', (_label, deliveryCode) => {
    expect(
      visibleDeliveryCode({
        status: OrderStatus.OUT_FOR_DELIVERY,
        deliveryMode: 'delivery',
        ...(deliveryCode !== undefined ? { deliveryCode } : {}),
      }),
    ).toBeNull();
  });

  it('keeps an old order six-digit code', () => {
    expect(
      visibleDeliveryCode({
        status: OrderStatus.CONFIRMED,
        deliveryMode: 'delivery',
        deliveryCode: '123456',
      }),
    ).toBe('123456');
  });

  it('shows nothing for a status this build does not know', () => {
    expect(
      visibleDeliveryCode({
        status: 'some_future_status',
        deliveryMode: 'delivery',
        deliveryCode: '0427',
      }),
    ).toBeNull();
  });

  // Locked: the code no longer closes the order, so it is not offered.
  describe('a locked delivery order', () => {
    it.each(ALL_STATUSES)('%s', status => {
      expect(
        visibleDeliveryCode({
          status,
          deliveryMode: 'delivery',
          deliveryCode: '0427',
          pickupLocked: true,
        }),
      ).toBeNull();
    });
  });

  it.each([false, undefined])('pickupLocked %p still shows the code', pickupLocked => {
    expect(
      visibleDeliveryCode({
        status: OrderStatus.CONFIRMED,
        deliveryMode: 'delivery',
        deliveryCode: '0427',
        ...(pickupLocked === undefined ? {} : { pickupLocked }),
      }),
    ).toBe('0427');
  });
});

/**
 * The "locked, contact support" card stands where the code would have stood:
 * the same statuses, on a delivery order only (a pickup says so in its own
 * section), and whether or not the server still sent the code.
 */
describe('isDeliveryCodeLocked', () => {
  const SHOWN: readonly OrderStatus[] = [
    OrderStatus.PENDING,
    OrderStatus.CONFIRMED,
    OrderStatus.DRIVER_ASSIGNED,
    OrderStatus.OUT_FOR_DELIVERY,
  ];

  describe('a locked delivery order', () => {
    it.each(ALL_STATUSES)('%s', status => {
      expect(isDeliveryCodeLocked({ status, deliveryMode: 'delivery', pickupLocked: true })).toBe(
        SHOWN.includes(status),
      );
    });
  });

  describe.each([
    ['a locked pickup order', { deliveryMode: 'pickup', pickupLocked: true }],
    ['a locked legacy order', { pickupLocked: true }],
    ['an unlocked delivery order', { deliveryMode: 'delivery', pickupLocked: false }],
    ['a delivery order with no flag', { deliveryMode: 'delivery' }],
  ] as const)('%s', (_label, fields) => {
    it.each(ALL_STATUSES)('%s', status => {
      expect(isDeliveryCodeLocked({ status, ...fields })).toBe(false);
    });
  });
});

/**
 * The order screen reloads every 30 seconds while a driver has the order, so
 * the code card turns into the received card without a pull. Keyed by the whole
 * enum: a status added later fails here until someone decides it.
 */
describe('orderRefetchIntervalMs', () => {
  const INTERVAL: Record<OrderStatus, number | false> = {
    [OrderStatus.PENDING]: false,
    [OrderStatus.PENDING_PAYMENT]: false,
    [OrderStatus.RESERVED]: false,
    [OrderStatus.CONFIRMED]: false,
    [OrderStatus.READY_FOR_PICKUP]: false,
    [OrderStatus.PICKED_UP]: false,
    [OrderStatus.COMPLETED]: false,
    [OrderStatus.DRIVER_ASSIGNED]: 30_000,
    [OrderStatus.OUT_FOR_DELIVERY]: 30_000,
    [OrderStatus.DELIVERED]: false,
    [OrderStatus.CANCELLED]: false,
    [OrderStatus.EXPIRED]: false,
    [OrderStatus.REFUNDED]: false,
  };

  it.each(ALL_STATUSES)('%s', status => {
    expect(orderRefetchIntervalMs(status)).toBe(INTERVAL[status]);
  });

  it.each([undefined, 'some_future_status'])('never polls for %p', status => {
    expect(orderRefetchIntervalMs(status)).toBe(false);
  });
});

describe('every received copy exists in English', () => {
  it.each(['pickupConfirmed', 'orderDelivered'])('%s', key => {
    expect((en.orders as Record<string, string>)[key]).toEqual(expect.any(String));
  });
});

/**
 * Reviewable once the order reached the customer: the end of the pickup chain
 * (PICKED_UP, or COMPLETED) and of the delivery chain (DELIVERED). Written per
 * status by hand and keyed by the whole enum, so a status added later fails
 * here until someone decides it.
 */
describe('canReviewOrder', () => {
  const CAN_REVIEW: Record<OrderStatus, boolean> = {
    [OrderStatus.PENDING]: false,
    [OrderStatus.PENDING_PAYMENT]: false,
    [OrderStatus.RESERVED]: false,
    [OrderStatus.CONFIRMED]: false,
    [OrderStatus.READY_FOR_PICKUP]: false,
    [OrderStatus.PICKED_UP]: true,
    [OrderStatus.COMPLETED]: true,
    [OrderStatus.DRIVER_ASSIGNED]: false,
    [OrderStatus.OUT_FOR_DELIVERY]: false,
    [OrderStatus.DELIVERED]: true,
    [OrderStatus.CANCELLED]: false,
    [OrderStatus.EXPIRED]: false,
    [OrderStatus.REFUNDED]: false,
  };

  it('the table covers every OrderStatus', () => {
    expect(Object.keys(CAN_REVIEW).sort()).toEqual([...ALL_STATUSES].sort());
  });

  it.each(ALL_STATUSES)('%s', status => {
    expect(canReviewOrder(status)).toBe(CAN_REVIEW[status]);
  });

  it('is false for a status this build does not know', () => {
    expect(canReviewOrder('some_future_status')).toBe(false);
  });
});

describe('isOrderExpired', () => {
  const HOUR = 3_600_000;
  const past = new Date(Date.now() - HOUR).toISOString();
  const future = new Date(Date.now() + HOUR).toISOString();

  describe('by status', () => {
    it('is expired when the backend says so, whatever expiresAt says', () => {
      expect(isOrderExpired({ status: OrderStatus.EXPIRED, expiresAt: future })).toBe(true);
    });

    it('is not expired for an active status with time left', () => {
      expect(isOrderExpired({ status: OrderStatus.RESERVED, expiresAt: future })).toBe(false);
    });
  });

  describe('by time', () => {
    // This is what disables the code input without waiting for a refetch.
    it('is expired once expiresAt has passed', () => {
      expect(isOrderExpired({ status: OrderStatus.RESERVED, expiresAt: past })).toBe(true);
    });

    /*
     * Past `expiresAt`, by status. An order already handed over or closed was
     * never "missed", and one out with the driver is never expired by the
     * server (`OrdersService.NOT_EXPIRABLE`): reading the clock there put
     * "Order expired" under a delivered order's success card and under the
     * delivery code the customer still has to give. Written out by hand over
     * the whole enum.
     */
    const EXPIRED_ONCE_PAST: Record<OrderStatus, boolean> = {
      [OrderStatus.PENDING]: true,
      // Closed by the payment check, not the clock (`NOT_EXPIRABLE` again): the
      // payment may still have gone through.
      [OrderStatus.PENDING_PAYMENT]: false,
      [OrderStatus.RESERVED]: true,
      [OrderStatus.CONFIRMED]: true,
      [OrderStatus.READY_FOR_PICKUP]: true,
      [OrderStatus.DRIVER_ASSIGNED]: true,
      [OrderStatus.EXPIRED]: true,
      [OrderStatus.OUT_FOR_DELIVERY]: false,
      [OrderStatus.PICKED_UP]: false,
      [OrderStatus.COMPLETED]: false,
      [OrderStatus.DELIVERED]: false,
      [OrderStatus.CANCELLED]: false,
      [OrderStatus.REFUNDED]: false,
    };

    it.each(Object.values(OrderStatus))('past expiresAt, %s', status => {
      expect(isOrderExpired({ status, expiresAt: past })).toBe(EXPIRED_ONCE_PAST[status]);
    });

    it('accepts a Date as well as a string', () => {
      expect(
        isOrderExpired({ status: OrderStatus.RESERVED, expiresAt: new Date(Date.now() - HOUR) }),
      ).toBe(true);
    });
  });

  describe('missing or malformed expiry', () => {
    it.each([undefined, null])('is not expired when expiresAt is %p', expiresAt => {
      expect(isOrderExpired({ status: OrderStatus.RESERVED, expiresAt })).toBe(false);
    });

    // Failing open is deliberate: reading an unparseable date as "expired"
    // would lock a valid pickup out of its own code.
    it('is not expired when expiresAt cannot be parsed', () => {
      expect(isOrderExpired({ status: OrderStatus.RESERVED, expiresAt: 'not-a-date' })).toBe(false);
    });

    it('still trusts an EXPIRED status when expiresAt is malformed', () => {
      expect(isOrderExpired({ status: OrderStatus.EXPIRED, expiresAt: 'not-a-date' })).toBe(true);
    });
  });
});

describe('getPickupErrorKey', () => {
  const ALL_ERRORS = [
    'CODE_EXPIRED',
    'INVALID_CODE',
    'PICKUP_ALREADY_DONE',
    'PICKUP_LOCKED',
    'ORDER_NOT_READY',
  ] as const;

  it.each(ALL_ERRORS)('maps %s to a translation key', error => {
    expect(getPickupErrorKey(error)).toMatch(/^orders\./);
  });

  it('has a real English translation behind every key', () => {
    const missing = ALL_ERRORS.filter(
      error =>
        (en.orders as Record<string, string>)[getPickupErrorKey(error).replace('orders.', '')] ==
        null,
    );

    expect(missing).toEqual([]);
  });

  // A backend that grows a new pickup error must not leak the code into the UI.
  it('falls back to a translated generic for an unrecognised code', () => {
    expect(getPickupErrorKey('SOME_NEW_CODE' as never)).toBe('orders.pickupFailed');
  });

  it.each([null, undefined])('falls back for %p', error => {
    expect(getPickupErrorKey(error)).toBe('orders.pickupFailed');
  });

  it('has a translation for the fallback itself', () => {
    expect((en.orders as Record<string, string>)['pickupFailed']).toBeTruthy();
  });
});

describe('getEstablishmentId', () => {
  // The field arrives raw or populated depending on the endpoint.
  it('returns a plain id unchanged', () => {
    expect(getEstablishmentId('est-1')).toBe('est-1');
  });

  it('reads _id from a populated document', () => {
    expect(getEstablishmentId({ _id: 'est-1' })).toBe('est-1');
  });

  it('falls back to id when _id is absent', () => {
    expect(getEstablishmentId({ id: 'est-1' })).toBe('est-1');
  });

  it('prefers _id when both are present', () => {
    expect(getEstablishmentId({ _id: 'mongo', id: 'other' })).toBe('mongo');
  });

  it.each([null, undefined, {}])('returns an empty string for %p', value => {
    expect(getEstablishmentId(value)).toBe('');
  });

  it('returns an empty string rather than "undefined" for an empty populated doc', () => {
    expect(getEstablishmentId({ _id: undefined, id: undefined })).toBe('');
  });
});

describe("isOrderExpired - by the server's clock, not the phone's", () => {
  const HOUR = 3_600_000;
  const SERVER = Date.parse('2026-10-22T10:00:00.000Z');
  let wall = SERVER;

  beforeEach(() => {
    jest.spyOn(performance, 'now').mockReturnValue(1000);
    jest.spyOn(Date, 'now').mockImplementation(() => wall);
    recordServerTime({ timestamp: new Date(SERVER).toISOString() });
  });

  afterEach(() => {
    resetServerClock();
    jest.restoreAllMocks();
    wall = SERVER;
  });

  it('a phone an hour ahead does not lock a valid pickup code out', () => {
    wall = SERVER + HOUR;
    const expiresAt = new Date(SERVER + 30 * 60_000).toISOString();
    expect(isOrderExpired({ status: OrderStatus.READY_FOR_PICKUP, expiresAt })).toBe(false);
  });

  it('a phone an hour behind does not keep an expired code usable', () => {
    wall = SERVER - HOUR;
    const expiresAt = new Date(SERVER - 60_000).toISOString();
    expect(isOrderExpired({ status: OrderStatus.READY_FOR_PICKUP, expiresAt })).toBe(true);
  });
});
