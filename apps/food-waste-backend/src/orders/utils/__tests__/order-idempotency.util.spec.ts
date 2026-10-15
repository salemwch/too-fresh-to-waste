/**
 * The Idempotency-Key header and the order fingerprint: what counts as the
 * same order (a retry, replayed) and what counts as a different one (refused).
 */
import { BadRequestException } from '@nestjs/common';

import type { CreateOrderDto } from '../../DTO/create-order.dto';
import {
  isDuplicateIdempotencyKey,
  orderRequestFingerprint,
  parseIdempotencyKey,
} from '../order-idempotency.util';

const base = (): CreateOrderDto =>
  ({
    items: [
      { offerId: 'aaaaaaaaaaaaaaaaaaaaaaaa', quantity: 1 },
      { offerId: 'bbbbbbbbbbbbbbbbbbbbbbbb', quantity: 2 },
    ],
    establishmentId: 'cccccccccccccccccccccccc',
    pickupTimeSlot: { startTime: '17:00', endTime: '18:00' },
    pickupDate: '2026-10-15T14:02:11.000Z',
    paymentMethod: 'cash_on_pickup',
  }) as CreateOrderDto;

describe('parseIdempotencyKey', () => {
  it.each([
    ['absent', undefined],
    ['null', null],
    ['empty', ''],
    ['blank', '   '],
  ])('treats an %s header as no key (older apps keep working)', (_case, raw) => {
    expect(parseIdempotencyKey(raw)).toBeUndefined();
  });

  it.each([
    ['a UUID', '3f2c9a1e-8b7d-4c6a-9e2f-1a2b3c4d5e6f'],
    ['16 URL-safe characters', 'abcDEF123_-xyzAB'],
    ['128 characters', 'a'.repeat(128)],
  ])('accepts %s', (_case, raw) => {
    expect(parseIdempotencyKey(raw)).toBe(raw);
  });

  it('takes the first value when the header arrives twice', () => {
    expect(parseIdempotencyKey(['abcDEF123_-xyzAB', 'other-value-0000'])).toBe('abcDEF123_-xyzAB');
  });

  it.each([
    ['too short', 'abc'],
    ['too long', 'a'.repeat(129)],
    ['spaces inside', 'abc def ghi jkl mno'],
    ['other punctuation', 'abcdefgh/ijklmnop'],
  ])('refuses a key that is %s instead of silently ignoring it', (_case, raw) => {
    expect(() => parseIdempotencyKey(raw)).toThrow(BadRequestException);
  });
});

describe('orderRequestFingerprint', () => {
  const fp = (over: Partial<CreateOrderDto> = {}) =>
    orderRequestFingerprint({ ...base(), ...over } as CreateOrderDto);

  it.each<[string, Partial<CreateOrderDto>]>([
    [
      'the pickup time of day (the app rebuilds it on every tap)',
      { pickupDate: '2026-10-15T14:09:54.000Z' },
    ],
    ['an edited note', { customerNotes: 'I will be late' }],
    ['edited pickup instructions', { pickupInstructions: 'Ring twice' }],
    ['items listed in another order', { items: [...base().items].reverse() }],
    ['an explicit pickup mode', { deliveryMode: 'pickup' }],
  ])('is unchanged by %s, so the retry is replayed', (_case, over) => {
    expect(fp(over)).toBe(fp());
  });

  it.each<[string, Partial<CreateOrderDto>]>([
    ['another quantity', { items: [{ offerId: 'aaaaaaaaaaaaaaaaaaaaaaaa', quantity: 3 }] }],
    ['another offer', { items: [{ offerId: 'dddddddddddddddddddddddd', quantity: 1 }] }],
    ['another shop', { establishmentId: 'eeeeeeeeeeeeeeeeeeeeeeee' }],
    ['another slot', { pickupTimeSlot: { startTime: '18:00', endTime: '19:00' } }],
    ['another day', { pickupDate: '2026-10-16T14:02:11.000Z' }],
    ['another payment method', { paymentMethod: 'online' }],
    ['delivery instead of pickup', { deliveryMode: 'delivery' }],
  ])('changes with %s, so the reused key is refused', (_case, over) => {
    expect(fp(over)).not.toBe(fp());
  });
});

describe('isDuplicateIdempotencyKey', () => {
  it('recognises the unique-index violation on the key', () => {
    expect(
      isDuplicateIdempotencyKey({ code: 11000, keyPattern: { customerId: 1, idempotencyKey: 1 } }),
    ).toBe(true);
  });

  it.each([
    ['another unique index', { code: 11000, keyPattern: { orderNumber: 1 } }],
    ['another error code', { code: 112, keyPattern: { idempotencyKey: 1 } }],
    ['no key pattern', { code: 11000 }],
    ['a plain Error', new Error('boom')],
    ['null', null],
  ])('ignores %s', (_case, error) => {
    expect(isDuplicateIdempotencyKey(error)).toBe(false);
  });
});
