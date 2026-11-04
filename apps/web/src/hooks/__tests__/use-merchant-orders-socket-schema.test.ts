import { OrderStatus } from '@foodwaste/shared';

import {
  closeNoticeSchema,
  newOrderPayloadSchema,
  orderStatusPayloadSchema,
} from '../use-merchant-orders-socket';

/**
 * `OrdersService.notifyMerchantNewOrder` sends `pricing: { subtotal }`, never
 * `pricing: { total }` - a merchant never sees delivery money. This test
 * feeds that exact stripped shape through the real Zod schema the socket
 * hook uses, so a schema that still required `pricing.total` (silently
 * failing every `order:new` event) would be caught here instead of in
 * production. See task-15-brief.md correction 3.
 */
describe('newOrderPayloadSchema - accepts the stripped backend payload', () => {
  it('accepts a payload whose pricing has only subtotal (the real shape)', () => {
    const payload = {
      event: 'order:new',
      data: {
        orderId: 'order-1',
        orderNumber: 'ORD-1',
        customerName: 'Amira',
        pricing: { subtotal: 10 },
      },
    };

    const result = newOrderPayloadSchema.safeParse(payload);
    expect(result.success).toBe(true);
  });

  it('accepts a payload with no pricing at all', () => {
    const payload = { data: { orderId: 'order-1', orderNumber: 'ORD-1' } };
    expect(newOrderPayloadSchema.safeParse(payload).success).toBe(true);
  });

  it('accepts a payload whose pricing carries the old `total` shape without `subtotal`, but never surfaces `total` as the price', () => {
    // `subtotal` is optional on `pricing` (task-17 B4 #3) for deploy skew with
    // a backend that has not shipped the field yet - the event must not fail
    // validation outright. The hook reads `data.pricing?.subtotal ?? null`,
    // so a payload that only carries `total` must resolve to `undefined`
    // here (and therefore `null` foodPrice downstream), never `17.777`.
    const payload = {
      data: { orderId: 'order-1', orderNumber: 'ORD-1', pricing: { total: 17.777 } },
    };

    const result = newOrderPayloadSchema.safeParse(payload);
    expect(result.success).toBe(true);
    expect(result.success && result.data.data?.pricing?.subtotal).toBeUndefined();
  });

  it('still rejects a payload missing the required orderId', () => {
    const payload = { data: { orderNumber: 'ORD-1', pricing: { subtotal: 10 } } };
    expect(newOrderPayloadSchema.safeParse(payload).success).toBe(false);
  });
});

/**
 * Every payload the three socket schemas can meet, accepted or refused. The
 * table pins what the schemas decide, not how they are written, so it holds
 * across a change of Zod API (classic to `zod/mini`, 2026-10-27).
 */
const ORDER = { orderId: 'order-1', orderNumber: 'ORD-1' };
const STATUS = { orderId: 'order-1', status: 'confirmed' };

describe.each([
  ['newOrderPayloadSchema', newOrderPayloadSchema],
  ['orderStatusPayloadSchema', orderStatusPayloadSchema],
  ['closeNoticeSchema', closeNoticeSchema],
] as const)('%s refuses what is not an object', (_name, schema) => {
  it.each([null, undefined, 'order:new', 42, []])('%p', value => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});

describe('newOrderPayloadSchema decides', () => {
  it.each([
    ['the wrapped shape', { data: ORDER }, true],
    ['the unwrapped fallback shape', ORDER, true],
    ['an empty object: every top-level field is optional', {}, true],
    ['an empty orderId', { data: { ...ORDER, orderId: '' } }, false],
    ['a missing orderNumber', { data: { orderId: 'order-1' } }, false],
    ['a numeric orderNumber', { data: { ...ORDER, orderNumber: 1 } }, false],
    ['a non-numeric subtotal', { data: { ...ORDER, pricing: { subtotal: '10' } } }, false],
    ['pricing that is not an object', { data: { ...ORDER, pricing: 10 } }, false],
    ['a non-string unwrapped orderId', { orderId: 1 }, false],
  ])('%s -> %s', (_case, payload, accepted) => {
    expect(newOrderPayloadSchema.safeParse(payload).success).toBe(accepted);
  });

  it('drops fields it does not declare', () => {
    const result = newOrderPayloadSchema.safeParse({ data: { ...ORDER, secret: 'x' }, extra: 1 });
    expect(result.success && result.data).toEqual({ data: ORDER });
  });
});

describe('orderStatusPayloadSchema decides', () => {
  it.each([
    ['a status change', { data: STATUS }, true],
    [
      'every optional field',
      {
        event: 'order:status_updated',
        timestamp: '2026-10-27T10:00:00Z',
        data: {
          ...STATUS,
          previousStatus: 'reserved',
          customerId: 'c',
          merchantId: 'm',
          establishmentId: 'e',
          message: 'm',
        },
      },
      true,
    ],
    ['no data', {}, false],
    ['an empty orderId', { data: { ...STATUS, orderId: '' } }, false],
    ['a status outside the order statuses', { data: { ...STATUS, status: 'shipped' } }, false],
    ['a status in upper case', { data: { ...STATUS, status: 'CONFIRMED' } }, false],
    ['a previousStatus outside them', { data: { ...STATUS, previousStatus: 'x' } }, false],
    ['a null optional field', { data: { ...STATUS, message: null } }, false],
  ])('%s -> %s', (_case, payload, accepted) => {
    expect(orderStatusPayloadSchema.safeParse(payload).success).toBe(accepted);
  });

  /*
   * Every status the backend can send, read from the shared enum rather than
   * restated: the hand-written list here lacked driver_assigned,
   * out_for_delivery and delivered, so those live updates were dropped and the
   * merchant saw a stale status until a refetch.
   */
  it.each(Object.values(OrderStatus))('accepts the status %s', status => {
    expect(orderStatusPayloadSchema.safeParse({ data: { ...STATUS, status } }).success).toBe(true);
  });

  it.each([OrderStatus.DRIVER_ASSIGNED, OrderStatus.OUT_FOR_DELIVERY, OrderStatus.DELIVERED])(
    'accepts the delivery status %s as previousStatus too',
    previousStatus => {
      expect(
        orderStatusPayloadSchema.safeParse({ data: { ...STATUS, previousStatus } }).success,
      ).toBe(true);
    },
  );
});

describe('closeNoticeSchema decides', () => {
  it.each([
    ['a code', { code: 'SESSION_REVOKED' }, true],
    ['a code with a message', { code: 'SESSION_REVOKED', message: 'x' }, true],
    ['no code', { message: 'x' }, false],
    ['a numeric code', { code: 4001 }, false],
  ])('%s -> %s', (_case, payload, accepted) => {
    expect(closeNoticeSchema.safeParse(payload).success).toBe(accepted);
  });
});
