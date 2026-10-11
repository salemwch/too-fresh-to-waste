import { ObjectId } from 'mongodb';

import {
  planOrderRepair,
  toObjectId,
  toPositiveInt,
} from '../../scripts/migrations/fix-wrongly-expired-orders';

describe('fix-wrongly-expired-orders validation', () => {
  describe('toObjectId', () => {
    const id = new ObjectId();

    it('keeps a driver ObjectId as-is', () => {
      expect(toObjectId(id)).toBe(id);
    });

    it('converts a 24-hex string from a legacy write', () => {
      expect(toObjectId(id.toHexString())?.equals(id)).toBe(true);
    });

    it.each([
      ['an operator object', { $ne: null }],
      ['a 12-char string ObjectId.isValid would accept', 'aaaaaaaaaaaa'],
      ['a non-hex 24-char string', 'z'.repeat(24)],
      ['a number', 42],
      ['null', null],
      ['undefined', undefined],
    ])('rejects %s, so it can never reach a filter', (_label, value) => {
      expect(toObjectId(value)).toBeNull();
    });
  });

  describe('toPositiveInt', () => {
    it.each([1, 3, Number.MAX_SAFE_INTEGER])('accepts %p', value => {
      expect(toPositiveInt(value)).toBe(value);
    });

    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, '2', null, undefined])(
      'rejects %p, so $inc cannot be negative, fractional or a type error',
      value => {
        expect(toPositiveInt(value)).toBeNull();
      },
    );
  });

  describe('planOrderRepair', () => {
    const orderId = new ObjectId();
    const offerA = new ObjectId();
    const offerB = new ObjectId();

    it('plans one correction per valid item', () => {
      const plan = planOrderRepair({
        _id: orderId,
        items: [
          { offerId: offerA, quantity: 2 },
          { offerId: offerB.toHexString(), quantity: 1 },
        ],
      });

      expect(plan).toEqual({
        ok: true,
        orderId,
        corrections: [
          { offerId: offerA, quantity: 2 },
          { offerId: offerB, quantity: 1 },
        ],
      });
    });

    it.each([
      ['missing', undefined],
      ['empty', []],
    ])('restores status with no inventory change when items are %s', (_label, items) => {
      expect(planOrderRepair({ _id: orderId, items })).toEqual({
        ok: true,
        orderId,
        corrections: [],
      });
    });

    it('rejects the whole order when one item is malformed - never a partial repair', () => {
      const plan = planOrderRepair({
        _id: orderId,
        items: [
          { offerId: offerA, quantity: 2 },
          { offerId: { $gt: '' }, quantity: 1 },
        ],
      });

      expect(plan).toEqual({ ok: false, reason: 'items[1] has an invalid offerId or quantity' });
    });

    it.each([
      ['a null item', [null]],
      ['a negative quantity', [{ offerId: offerA, quantity: -3 }]],
      ['a string quantity', [{ offerId: offerA, quantity: '3' }]],
    ])('rejects %s', (_label, items) => {
      expect(planOrderRepair({ _id: orderId, items }).ok).toBe(false);
    });

    it('rejects items that are not an array', () => {
      expect(planOrderRepair({ _id: orderId, items: { 0: {} } })).toEqual({
        ok: false,
        reason: 'items is not an array',
      });
    });

    it('rejects an order whose _id is not an ObjectId', () => {
      expect(planOrderRepair({ _id: { $exists: true }, items: [] }).ok).toBe(false);
    });
  });
});
