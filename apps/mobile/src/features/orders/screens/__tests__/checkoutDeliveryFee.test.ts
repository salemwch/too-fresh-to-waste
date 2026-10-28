/**
 * The fee the checkout screen QUOTES must equal the fee the backend CHARGES.
 *
 * This is the regression that motivated moving the calculation into
 * `@foodwaste/shared`. Before that, this screen carried:
 *
 *     const DELIVERY_FEE_TND = 4;   // mirrors FLAT_DELIVERY_FEE in the backend
 *
 * with a comment instructing the next person to "change both together". When
 * the backend moved to distance bands, nobody did - so the app quoted a flat
 * 4 TND while the API charged anywhere from 2 to 24. A customer would have been
 * shown one total and charged another, and nothing in either codebase would
 * have failed.
 *
 * There is now exactly one implementation, so the two cannot disagree. These
 * tests assert the property that makes that worth relying on, and pin the
 * published bands so a change to them is a deliberate act rather than a
 * side-effect.
 */

import { splitDeliveryFee } from '@foodwaste/shared';

import { quoteDeliveryFee } from '../../utils/checkoutPricing';

/*
 * The function the screen itself calls. This file used to carry its own copy
 * of the screen's formula, which kept passing after the screen changed.
 */
const quotedFee = (isDelivery: boolean, distanceKm: number | null): number | null =>
  quoteDeliveryFee(isDelivery ? 'delivery' : 'pickup', distanceKm);

/** For the bands: a known distance always has a quote. */
const knownFee = (distanceKm: number): number => {
  const fee = quotedFee(true, distanceKm);
  if (fee === null) throw new Error(`no quote for ${distanceKm} km`);
  return fee;
};

describe('the fee quoted at checkout', () => {
  it('is zero for pickup at any distance', () => {
    // Pickup must never carry a delivery fee - the original bug in this file
    // charged 4 TND for collecting your own food from a counter.
    for (const km of [0, 1, 5, 13.5, 40, 200]) {
      expect(quotedFee(false, km)).toBe(0);
    }
  });

  it('follows the published bands for delivery', () => {
    const table: ReadonlyArray<readonly [number, number]> = [
      [1, 2],
      [2.5, 2],
      [3, 2],
      [5.5, 5],
      [8.5, 8],
      [10.5, 10],
      [13.5, 13],
      [15, 14],
    ];
    for (const [km, fee] of table) {
      expect(knownFee(km)).toBe(fee);
    }
  });

  it('quotes nothing for a delivery until the distance is known', () => {
    // `distanceKm` is null until the delivery point is found. Any number here
    // would be a guess: the cheapest band undercharges a long trip and zero is
    // a free delivery the backend will not honour. The screen shows
    // "Calculating…" and blocks the order instead (DESIGN.md §16).
    expect(quotedFee(true, null)).toBeNull();
    expect(quotedFee(true, Number.NaN)).toBeNull();
  });

  it('quotes zero for pickup even with no distance', () => {
    expect(quotedFee(false, null)).toBe(0);
  });

  it('never quotes zero for a delivery order', () => {
    // A zero quote is worse than a wrong one: the customer is shown a free
    // delivery and then charged for it.
    for (let km = 0; km <= 50; km += 0.5) {
      expect(knownFee(km)).toBeGreaterThan(0);
    }
  });

  it('never quotes less for a longer trip', () => {
    let previous = 0;
    for (let km = 0.1; km <= 50; km += 0.1) {
      const fee = knownFee(km);
      expect(fee).toBeGreaterThanOrEqual(previous);
      previous = fee;
    }
  });

  it('is unbounded, because there is no distance limit any more', () => {
    // The 5 km gate is gone from both the backend and this screen. A customer
    // 40 km out gets a price, not a rejection.
    expect(knownFee(40)).toBeGreaterThan(knownFee(13.5));
    expect(knownFee(120)).toBeGreaterThan(knownFee(40));
  });
});

describe('what the quote implies for the driver', () => {
  it('pays the driver a share, never a flat minimum', () => {
    // The old model paid a flat 3 TND, which the 2 TND band cannot cover.
    const { driverEarnings } = splitDeliveryFee(knownFee(1));
    // 80% of the 2 TND short-distance band.
    expect(driverEarnings).toBe(1.6);
    expect(driverEarnings).toBeLessThan(3);
  });

  it('never leaves the platform funding a delivery', () => {
    for (let km = 0.1; km <= 50; km += 0.5) {
      const { platformCommission } = splitDeliveryFee(knownFee(km));
      expect(platformCommission).toBeGreaterThanOrEqual(0);
    }
  });

  it('splits exactly what the customer was quoted', () => {
    for (const km of [1, 3, 6, 9, 12, 20, 45]) {
      const fee = knownFee(km);
      const { driverEarnings, platformCommission } = splitDeliveryFee(fee);
      expect(driverEarnings + platformCommission).toBeCloseTo(fee, 10);
    }
  });
});
