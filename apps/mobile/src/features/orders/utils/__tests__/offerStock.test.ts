import { OfferStatus } from '@/features/offers/types/offer.types';

import { offerStock } from '../offerStock';

const active = (availableQuantity: number | undefined, isSoldOut = false) =>
  ({ status: OfferStatus.ACTIVE, isActive: true, isSoldOut, availableQuantity }) as Parameters<
    typeof offerStock
  >[0];

describe('offerStock', () => {
  it.each([
    ['more than chosen', 5, 2, { kind: 'ok' }],
    ['exactly as many as chosen', 2, 2, { kind: 'ok' }],
    ['one fewer than chosen', 1, 2, { kind: 'fewer', left: 1 }],
    ['none', 0, 1, { kind: 'soldOut' }],
    ['a negative count (oversold)', -1, 1, { kind: 'soldOut' }],
    // A fraction is never a bag: what can be ordered is the whole part.
    ['a fraction below one', 0.5, 1, { kind: 'soldOut' }],
    ['a fraction above the choice', 2.9, 3, { kind: 'fewer', left: 2 }],
  ] as const)('reads %s as %j', (_label, left, quantity, expected) => {
    expect(offerStock(active(left), quantity)).toEqual(expected);
  });

  it.each([
    ['missing', undefined],
    ['not a number', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('leaves an unknown count (%s) to the server', (_label, left) => {
    expect(offerStock(active(left), 3)).toEqual({ kind: 'ok' });
  });

  it('believes the sold-out flag over a count that says otherwise', () => {
    expect(offerStock(active(4, true), 1)).toEqual({ kind: 'soldOut' });
  });

  it.each([
    [OfferStatus.SOLD_OUT, 'soldOut'],
    [OfferStatus.EXPIRED, 'expired'],
    [OfferStatus.DRAFT, 'unavailable'],
    [OfferStatus.CANCELLED, 'unavailable'],
    [OfferStatus.SUSPENDED, 'unavailable'],
    [OfferStatus.PAUSED, 'unavailable'],
    [OfferStatus.ACTIVE, 'ok'],
  ] as const)('reads status %s as %s, whatever the count', (status, kind) => {
    expect(
      offerStock({ status, isActive: true, isSoldOut: false, availableQuantity: 9 }, 1).kind,
    ).toBe(kind);
  });

  // The flags the offer page reads (`isOfferActive`): an ACTIVE status alone
  // does not make it orderable.
  it('reads an offer the shop hid as unavailable', () => {
    expect(offerStock({ ...active(9), isActive: false }, 1)).toEqual({ kind: 'unavailable' });
  });

  it('reads an offer flagged expired as expired', () => {
    expect(offerStock({ ...active(9), isExpired: true }, 1)).toEqual({ kind: 'expired' });
  });

  it('covers every status the app knows', () => {
    // A status added later fails here until this table (and offerStock) says
    // whether an order can be placed on it.
    expect(Object.values(OfferStatus).sort()).toEqual(
      [
        OfferStatus.ACTIVE,
        OfferStatus.CANCELLED,
        OfferStatus.DRAFT,
        OfferStatus.EXPIRED,
        OfferStatus.SOLD_OUT,
        OfferStatus.SUSPENDED,
        OfferStatus.PAUSED,
      ].sort(),
    );
  });
});
