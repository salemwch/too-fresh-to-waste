/**
 * "Orderable now", "window open" and "comeback": the one definition the five
 * writes that can put an offer back on sale, and the favourite-back engine,
 * read. Boundaries are exact here; orderable-order-parity.integration.spec.ts
 * proves the same rule against order creation itself.
 */
import { OfferStatus } from '@foodwaste/shared';

import {
  afterWrite,
  availableBags,
  comebackReasonOf,
  isOrderableNow,
  ORDER_BOOKING_HORIZON_DAYS,
  ORDERABLE_FIELDS,
  type OrderableOffer,
  windowOpenAt,
  withComebackStamp,
} from '../orderable.util';

const NOW = new Date('2026-10-29T10:00:00.000Z');
const MIN = 60_000;
const DAY = 86_400_000;
const at = (ms: number): Date => new Date(NOW.getTime() + ms);

const OPEN = {
  status: OfferStatus.ACTIVE,
  isActive: true,
  totalQuantity: 5,
  reservedQuantity: 1,
  soldQuantity: 1,
  availableFrom: at(-60 * MIN),
  availableUntil: at(240 * MIN),
  pickupTimeSlots: [{ maxOrders: 5, currentOrders: 0 }],
} satisfies OrderableOffer;
const offer = (over: OrderableOffer): OrderableOffer => ({ ...OPEN, ...over });

describe('windowOpenAt', () => {
  it.each([
    ['ends in a millisecond', at(1), true],
    ['ends exactly now', NOW, false],
    ['ended a millisecond ago', at(-1), false],
    ['ends later, as an ISO string', at(MIN).toISOString(), true],
    ['has no end', undefined, false],
    ['has a null end', null, false],
    ['has an unreadable end', 'garbage', false],
    ['has a number for an end', NOW.getTime() + MIN, false],
  ])('a window that %s is open: %s', (_c, until, expected) => {
    expect(windowOpenAt(until, NOW)).toBe(expected);
  });
});

describe('isOrderableNow', () => {
  it('is true for an ACTIVE, visible offer with bags, an open window and a slot with room', () => {
    expect(isOrderableNow(OPEN, NOW)).toBe(true);
  });

  it.each(Object.values(OfferStatus).filter(s => s !== OfferStatus.ACTIVE))(
    'is false for a %s offer',
    status => {
      expect(isOrderableNow(offer({ status }), NOW)).toBe(false);
    },
  );

  it.each([
    ['hidden', false],
    ['missing the flag', undefined],
    ['flagged "true" as text', 'true'],
  ])('is false for an offer %s (public listings match isActive: true)', (_c, isActive) => {
    expect(isOrderableNow(offer({ isActive }), NOW)).toBe(false);
  });

  it.each([
    ['no bag left', 3, 2, false],
    ['more taken than the total', 4, 2, false],
    ['one bag left', 2, 2, true],
    ['counts missing (schema defaults are 0)', undefined, undefined, true],
  ])('with %s', (_c, reservedQuantity, soldQuantity, expected) => {
    expect(isOrderableNow(offer({ reservedQuantity, soldQuantity }), NOW)).toBe(expected);
  });

  it('is false when the total is unreadable', () => {
    expect(isOrderableNow(offer({ totalQuantity: 'many' }), NOW)).toBe(false);
  });

  it.each([
    ['ended a millisecond ago', at(-1), false],
    ['ends exactly now', NOW, false],
    ['ends in a millisecond', at(1), true],
  ])('when the window %s', (_c, availableUntil, expected) => {
    expect(isOrderableNow(offer({ availableUntil }), NOW)).toBe(expected);
  });

  it.each([
    ['opens tomorrow', at(DAY), true],
    ['opens exactly at the booking horizon', at(ORDER_BOOKING_HORIZON_DAYS * DAY), true],
    ['opens a millisecond past the horizon', at(ORDER_BOOKING_HORIZON_DAYS * DAY + 1), false],
    ['has an unreadable start', 'garbage', false],
  ])('when the window %s', (_c, availableFrom, expected) => {
    const availableUntil = at(ORDER_BOOKING_HORIZON_DAYS * DAY + 2 * DAY);
    expect(isOrderableNow(offer({ availableFrom, availableUntil }), NOW)).toBe(expected);
  });

  it.each([
    ['no slot', [], false],
    ['no slot list', undefined, false],
    ['a slot list that is not a list', 'slots', false],
    ['every slot full', [{ maxOrders: 2, currentOrders: 2 }], false],
    [
      'a full slot and one with room',
      [
        { maxOrders: 1, currentOrders: 1 },
        { maxOrders: 3, currentOrders: 2 },
      ],
      true,
    ],
    ['a slot with no limit', [{ maxOrders: null, currentOrders: 40 }], true],
    // The schema's own "no limit": the key is absent (offer.schema.ts:22).
    ['a slot whose limit was never set', [{ currentOrders: 40 }], true],
    ['a slot with no count yet', [{ maxOrders: 1 }], true],
  ])('with %s', (_c, pickupTimeSlots, expected) => {
    expect(isOrderableNow(offer({ pickupTimeSlots }), NOW)).toBe(expected);
  });
});

describe('availableBags', () => {
  it('is the total minus reserved and sold', () => {
    expect(availableBags({ totalQuantity: 7, reservedQuantity: 2, soldQuantity: 3 })).toBe(2);
  });
});

describe('comebackReasonOf', () => {
  const open = (status: OfferStatus) => ({ status, availableUntil: at(60 * MIN) });
  const ended = (status: OfferStatus) => ({ status, availableUntil: at(-60 * MIN) });

  it.each([
    ['SOLD_OUT inside its window', open(OfferStatus.SOLD_OUT), 'stock'],
    ['SOLD_OUT past its window', ended(OfferStatus.SOLD_OUT), 'time'],
    ['EXPIRED', ended(OfferStatus.EXPIRED), 'time'],
    ['EXPIRED, its stored end still ahead', open(OfferStatus.EXPIRED), 'time'],
    ['ACTIVE past its window', ended(OfferStatus.ACTIVE), 'time'],
    [
      'ACTIVE whose window ends exactly now',
      { status: OfferStatus.ACTIVE, availableUntil: NOW },
      'time',
    ],
    [
      'SOLD_OUT whose window ends in a millisecond',
      { status: OfferStatus.SOLD_OUT, availableUntil: at(1) },
      'stock',
    ],
  ] as const)('an offer that was %s and is orderable now came back by %s', (_c, before, reason) => {
    expect(comebackReasonOf(before, OPEN, NOW)).toBe(reason);
  });

  it.each([
    ['ACTIVE inside its window (no ending: a slot freed, an edit)', open(OfferStatus.ACTIVE)],
    ['CANCELLED (undoing a cancel)', ended(OfferStatus.CANCELLED)],
    ['SUSPENDED (moderation lifted)', ended(OfferStatus.SUSPENDED)],
    ['DRAFT (a first publication)', open(OfferStatus.DRAFT)],
  ])('an offer that was %s did not come back', (_c, before) => {
    expect(comebackReasonOf(before, OPEN, NOW)).toBeNull();
  });

  // An offer read without its window cannot be judged ended: failing closed
  // (no stamp) beats announcing a comeback on a field that was never read.
  // EXPIRED needs no window to be known to have ended.
  it.each([
    [OfferStatus.ACTIVE, 'missing', undefined],
    [OfferStatus.ACTIVE, 'unreadable', 'garbage'],
    [OfferStatus.SOLD_OUT, 'missing', undefined],
    [OfferStatus.SOLD_OUT, 'unreadable', 'garbage'],
  ])('an offer that was %s, its stored end %s, did not come back', (status, _c, availableUntil) => {
    expect(comebackReasonOf({ status, availableUntil }, OPEN, NOW)).toBeNull();
  });

  it.each([
    ['missing', undefined],
    ['unreadable', 'garbage'],
  ])('an EXPIRED offer, its stored end %s, still came back by time', (_c, availableUntil) => {
    expect(comebackReasonOf({ status: OfferStatus.EXPIRED, availableUntil }, OPEN, NOW)).toBe(
      'time',
    );
  });

  it('a late release (window ended) is not a comeback: not orderable after', () => {
    const late = offer({ availableUntil: at(-30 * MIN) });
    expect(comebackReasonOf(ended(OfferStatus.SOLD_OUT), late, NOW)).toBeNull();
  });

  it('a reopened offer that is hidden is not a comeback', () => {
    expect(
      comebackReasonOf(open(OfferStatus.SOLD_OUT), offer({ isActive: false }), NOW),
    ).toBeNull();
  });

  it('a reactivation into a window past the booking horizon is not a comeback', () => {
    const far = offer({ availableFrom: at(31 * DAY), availableUntil: at(32 * DAY) });
    expect(comebackReasonOf(ended(OfferStatus.EXPIRED), far, NOW)).toBeNull();
  });
});

describe('afterWrite', () => {
  it('lays the written fields over the offer', () => {
    expect(
      afterWrite(offer({ status: OfferStatus.SOLD_OUT }), { status: OfferStatus.ACTIVE }),
    ).toEqual(OPEN);
  });

  it('keeps the stored value where the write leaves a field undefined', () => {
    expect(afterWrite(OPEN, { totalQuantity: undefined }).totalQuantity).toBe(5);
  });

  it('keeps a written null: it is the new value, not a gap to fill from the stored one', () => {
    // PATCH /offers/:id { pickupTimeSlots: null } is reachable (@IsOptional()).
    expect(afterWrite(OPEN, { pickupTimeSlots: null }).pickupTimeSlots).toBeNull();
  });

  it('reads a Mongoose-style document, whose fields are getters a spread would miss', () => {
    const stored = Object.create({
      get status() {
        return OfferStatus.SOLD_OUT;
      },
      get totalQuantity() {
        return 5;
      },
    }) as OrderableOffer;
    expect(afterWrite(stored, {})).toMatchObject({
      status: OfferStatus.SOLD_OUT,
      totalQuantity: 5,
    });
  });

  it('reads exactly the fields ORDERABLE_FIELDS selects', () => {
    expect(Object.keys(afterWrite({}, {})).sort()).toEqual(ORDERABLE_FIELDS.split(' ').sort());
  });
});

describe('withComebackStamp', () => {
  it('is the plain $set when the write is not a comeback', () => {
    expect(withComebackStamp({ status: OfferStatus.ACTIVE }, null, NOW)).toEqual({
      $set: { status: OfferStatus.ACTIVE },
    });
  });

  it('adds one to the sequence and records when and why, in the same update', () => {
    expect(withComebackStamp({ status: OfferStatus.ACTIVE }, 'time', NOW)).toEqual({
      $set: { status: OfferStatus.ACTIVE, 'comeback.at': NOW, 'comeback.reason': 'time' },
      $inc: { 'comeback.seq': 1 },
    });
  });
});
