import {
  DEFAULT_DRIVER_SHARE,
  DELIVERY_FEE_AT_LIMIT,
  DELIVERY_FEE_BANDS,
  DELIVERY_FEE_STEP_FEE,
  DELIVERY_FEE_STEP_KM,
  DELIVERY_FEE_TABLE_LIMIT_KM,
  calculateDeliveryFee,
  splitDeliveryFee,
  type DeliveryFeeBand,
} from '../deliveryFee';

/**
 * Money logic: the fee the checkout screen quotes and the fee the backend
 * charges are both this module, and the split decides what a driver is paid.
 *
 * The cases that matter are the edges - band boundaries, the end of the table,
 * nonsense distances and out-of-range shares - so they are enumerated rather
 * than sampled. Expected fees are written as literals from the published price
 * list, never derived from the module's own constants, so a change to a band
 * fails here instead of silently moving the expectation with it.
 */

/** The published price list, in integer centi-km so the reference has no floats. */
const referenceFeeForCentiKm = (cm: number): number => {
  if (cm <= 300) return 2;
  if (cm <= 550) return 5;
  if (cm <= 850) return 8;
  if (cm <= 1050) return 10;
  if (cm <= 1350) return 13;
  return 13 + Math.ceil((cm - 1350) / 150);
};

const toCents = (tnd: number): number => Math.round(tnd * 100);

describe('DELIVERY_FEE_BANDS', () => {
  it('is frozen, so no consumer can add or remove a band at runtime', () => {
    expect(Object.isFrozen(DELIVERY_FEE_BANDS)).toBe(true);
    // Modules compile to strict mode, where writing to a frozen array throws.
    expect(() => (DELIVERY_FEE_BANDS as DeliveryFeeBand[]).push({ upToKm: 99, fee: 0 })).toThrow(
      TypeError,
    );
    expect(DELIVERY_FEE_BANDS).toHaveLength(5);
  });

  it('freezes only the array, not the band objects inside it', () => {
    // Reported gap: Object.freeze is shallow. `readonly` stops a typed caller,
    // but an untyped one could still reprice a band for every later caller in
    // the process. Flip this assertion when the bands are deep-frozen.
    expect(DELIVERY_FEE_BANDS.every(band => Object.isFrozen(band))).toBe(false);
  });

  it('lists the published bands, contiguous from 3 km and strictly increasing', () => {
    expect(DELIVERY_FEE_BANDS.map(b => [b.upToKm, b.fee])).toEqual([
      [3, 2],
      [5.5, 5],
      [8.5, 8],
      [10.5, 10],
      [13.5, 13],
    ]);
    for (let i = 1; i < DELIVERY_FEE_BANDS.length; i++) {
      const prev = DELIVERY_FEE_BANDS[i - 1];
      const cur = DELIVERY_FEE_BANDS[i];
      expect(cur.upToKm).toBeGreaterThan(prev.upToKm);
      expect(cur.fee).toBeGreaterThan(prev.fee);
    }
  });

  it('ends exactly where the per-step rule takes over, at the fee that rule adds to', () => {
    const last = DELIVERY_FEE_BANDS[DELIVERY_FEE_BANDS.length - 1];
    expect(last.upToKm).toBe(DELIVERY_FEE_TABLE_LIMIT_KM);
    expect(last.fee).toBe(DELIVERY_FEE_AT_LIMIT);
    expect([DELIVERY_FEE_TABLE_LIMIT_KM, DELIVERY_FEE_AT_LIMIT]).toEqual([13.5, 13]);
    expect([DELIVERY_FEE_STEP_KM, DELIVERY_FEE_STEP_FEE]).toEqual([1.5, 1]);
  });
});

describe('calculateDeliveryFee', () => {
  describe('a distance that cannot be priced is charged the first band, never less', () => {
    it.each([
      ['zero', 0],
      ['negative zero', -0],
      ['a negative distance', -4],
      ['a large negative distance', -1000],
      ['NaN (missing coordinate)', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['-Infinity', Number.NEGATIVE_INFINITY],
    ])('%s costs 2 TND', (_label, km) => {
      // A bad coordinate must not become a free or negative delivery.
      expect(calculateDeliveryFee(km)).toBe(2);
    });

    it('prices a sub-centimetre distance as the first band, not as zero', () => {
      // 0.004 km rounds to 0.00 before comparison - still the first band.
      expect(calculateDeliveryFee(0.004)).toBe(2);
      expect(calculateDeliveryFee(Number.MIN_VALUE)).toBe(2);
    });
  });

  describe.each([
    // [upToKm, fee in band, fee of the next band]
    [3, 2, 5],
    [5.5, 5, 8],
    [8.5, 8, 10],
    [10.5, 10, 13],
    [13.5, 13, 14],
  ])('the boundary at %p km', (upToKm, fee, nextFee) => {
    it(`is upper-inclusive: exactly ${upToKm} km costs ${fee} TND`, () => {
      expect(calculateDeliveryFee(upToKm)).toBe(fee);
    });

    it('stays in the band one centimetre below', () => {
      expect(calculateDeliveryFee(upToKm - 0.01)).toBe(fee);
    });

    it('absorbs floating-point noise just above the edge', () => {
      // haversineKm returns values like 5.500000000000001; those must not be
      // priced as the next band.
      expect(calculateDeliveryFee(upToKm + 1e-12)).toBe(fee);
      expect(calculateDeliveryFee(upToKm + 1e-9)).toBe(fee);
      expect(calculateDeliveryFee(upToKm + 0.004)).toBe(fee);
    });

    it(`moves to ${nextFee} TND one centimetre above`, () => {
      expect(calculateDeliveryFee(upToKm + 0.01)).toBe(nextFee);
    });
  });

  it('keeps the real haversine output 5.500000000000001 in the 5.5 km band', () => {
    expect(calculateDeliveryFee(5.500000000000001)).toBe(5);
  });

  describe('beyond the 13.5 km table, every started 1.5 km step adds 1 TND', () => {
    it.each([
      [13.51, 14],
      [14, 14],
      [15, 14],
      [15.01, 15],
      [16.5, 15],
      [16.51, 16],
      [18, 16],
      [19.5, 17],
      [40, 31],
      [100, 71],
      [1_000_000, 666_671],
    ])('%p km costs %p TND', (km, fee) => {
      expect(calculateDeliveryFee(km)).toBe(fee);
    });

    it('stays finite for the largest finite distance', () => {
      const fee = calculateDeliveryFee(Number.MAX_VALUE);
      expect(Number.isFinite(fee)).toBe(true);
      expect(fee).toBeGreaterThan(DELIVERY_FEE_AT_LIMIT);
    });
  });

  it('matches the published price list at every centimetre from 0.01 to 60 km', () => {
    // Exhaustive against an integer-arithmetic reference: catches any float
    // drift at a band edge or a step edge that hand-picked cases would miss.
    const mismatches: Array<[number, number, number]> = [];
    for (let cm = 1; cm <= 6000; cm++) {
      const km = cm / 100;
      const actual = calculateDeliveryFee(km);
      const expected = referenceFeeForCentiKm(cm);
      if (actual !== expected) mismatches.push([km, actual, expected]);
    }
    expect(mismatches).toEqual([]);
  });

  it('is pure: the same distance always yields the same fee', () => {
    const first = calculateDeliveryFee(7.25);
    expect(calculateDeliveryFee(7.25)).toBe(first);
    expect(first).toBe(8);
  });
});

describe('splitDeliveryFee', () => {
  it('pays the driver 80% by default and the platform the remaining 20%', () => {
    expect(DEFAULT_DRIVER_SHARE).toBe(0.8);
    expect(splitDeliveryFee(10)).toEqual({ driverEarnings: 8, platformCommission: 2 });
    expect(splitDeliveryFee(10)).toEqual(splitDeliveryFee(10, DEFAULT_DRIVER_SHARE));
    expect(splitDeliveryFee(10, undefined)).toEqual(splitDeliveryFee(10, DEFAULT_DRIVER_SHARE));
  });

  it.each([
    [2, 1.6, 0.4],
    [5, 4, 1],
    [8, 6.4, 1.6],
    [10, 8, 2],
    [13, 10.4, 2.6],
    [14, 11.2, 2.8],
    [31, 24.8, 6.2],
  ])('splits a %p TND band fee into %p / %p', (fee, driver, platform) => {
    expect(splitDeliveryFee(fee)).toEqual({ driverEarnings: driver, platformCommission: platform });
  });

  describe('a fee that cannot be split pays nobody', () => {
    it.each([
      ['zero', 0],
      ['a negative fee', -5],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['-Infinity', Number.NEGATIVE_INFINITY],
    ])('%s yields 0 / 0', (_label, fee) => {
      // A negative or non-finite fee must not turn into a negative payout.
      expect(splitDeliveryFee(fee)).toEqual({ driverEarnings: 0, platformCommission: 0 });
      expect(splitDeliveryFee(fee, 1)).toEqual({ driverEarnings: 0, platformCommission: 0 });
    });
  });

  describe('an out-of-range driver share falls back to the 80% default', () => {
    it.each([
      ['negative', -0.1],
      ['just below zero', -Number.EPSILON],
      ['just above one', 1.0001],
      ['greater than one', 2],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['-Infinity', Number.NEGATIVE_INFINITY],
    ])('%s', (_label, share) => {
      // Never a negative payout and never more than 100% of the fee.
      expect(splitDeliveryFee(13, share)).toEqual({
        driverEarnings: 10.4,
        platformCommission: 2.6,
      });
    });
  });

  describe('the inclusive ends of the valid share range are honoured', () => {
    it('share 0 gives the whole fee to the platform', () => {
      expect(splitDeliveryFee(13, 0)).toEqual({ driverEarnings: 0, platformCommission: 13 });
    });

    it('share 1 gives the whole fee to the driver', () => {
      expect(splitDeliveryFee(13, 1)).toEqual({ driverEarnings: 13, platformCommission: 0 });
    });

    it('a non-default share in range is used as given', () => {
      expect(splitDeliveryFee(10, 0.67)).toEqual({ driverEarnings: 6.7, platformCommission: 3.3 });
    });
  });

  // Conservation: the halves must sum to exactly what the customer paid, or
  // settlement reconciliation shows an unexplained cent. Asserted in integer
  // cents - adding two doubles like 0.05 + 0.01 yields 0.060000000000000005,
  // which is float representation, not a lost cent.
  const CENT_FEES = [
    0.01, 0.03, 0.05, 0.07, 0.99, 1, 1.01, 2, 2.35, 3.33, 5, 7.77, 9.99, 12.34, 13, 13.37, 14,
    25.55, 99.99, 123.45,
  ];

  describe.each([0, 0.33, 0.5, 0.67, 0.8, 1])('with driver share %p', share => {
    it.each(CENT_FEES)('the halves of %p TND sum to the fee to the cent', fee => {
      const { driverEarnings, platformCommission } = splitDeliveryFee(fee, share);
      expect(toCents(driverEarnings) + toCents(platformCommission)).toBe(toCents(fee));
      expect(driverEarnings).toBeGreaterThanOrEqual(0);
      expect(platformCommission).toBeGreaterThanOrEqual(0);
      // Payouts are whole cents, never a fraction of one.
      expect(toCents(driverEarnings) / 100).toBe(driverEarnings);
      expect(toCents(platformCommission) / 100).toBe(platformCommission);
    });
  });

  it('conserves every cent-precision fee from 0.01 to 100.00 TND at every share tried', () => {
    const failures: Array<[number, number]> = [];
    for (const share of [0, 0.1, 0.33, 0.5, 0.67, 0.8, 0.95, 1]) {
      for (let c = 1; c <= 10_000; c++) {
        const { driverEarnings, platformCommission } = splitDeliveryFee(c / 100, share);
        if (toCents(driverEarnings) + toCents(platformCommission) !== c) failures.push([c, share]);
      }
    }
    expect(failures).toEqual([]);
  });

  it('conserves every fee calculateDeliveryFee can produce up to 60 km', () => {
    for (let cm = 1; cm <= 6000; cm += 7) {
      const fee = calculateDeliveryFee(cm / 100);
      const { driverEarnings, platformCommission } = splitDeliveryFee(fee);
      expect(toCents(driverEarnings) + toCents(platformCommission)).toBe(toCents(fee));
    }
  });

  describe('sub-cent (millime) fees - current behaviour, reported as a gap', () => {
    // TND is quoted to the millime but the split rounds both halves to the cent,
    // so a fee with an odd millime is NOT conserved: the halves sum to a
    // different amount than the customer paid. Unreachable today because
    // calculateDeliveryFee only returns whole TND, but nothing in the signature
    // prevents a millime fee. These pin today's output so a fix is a visible,
    // deliberate change.
    it('2.345 TND splits into halves that sum to 2.35, not 2.345', () => {
      expect(splitDeliveryFee(2.345)).toEqual({ driverEarnings: 1.88, platformCommission: 0.47 });
    });

    it('0.005 TND gives the platform 0.01, more than the whole fee', () => {
      expect(splitDeliveryFee(0.005)).toEqual({ driverEarnings: 0, platformCommission: 0.01 });
    });

    it('0.005 TND at share 1 pays the driver more than the fee and the platform -0', () => {
      const split = splitDeliveryFee(0.005, 1);
      expect(split.driverEarnings).toBe(0.01);
      expect(Object.is(split.platformCommission, -0)).toBe(true);
    });
  });
});
