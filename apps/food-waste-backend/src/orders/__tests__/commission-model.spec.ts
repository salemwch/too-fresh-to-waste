/**
 * The commission-settlement model - pure rules.
 *
 * Source of truth: `.claude/work/commission-settlement-model.md`, amended by
 * `.claude/work/driver-settlement-rounds-and-reports.md`. Every worked example
 * in them is a row here, so the documents and the code cannot drift without a
 * test going red.
 *
 * The model in one paragraph: every sale adds 19% of its food subtotal to the
 * establishment's `commissionDue`. The debt is collected in rounds: once the
 * balance reaches the threshold, a round takes all of it, and every sale whose
 * payment TFTW controls settles `min(round left, subtotal)` until the round
 * ends; the 19% accrued meanwhile waits for the next round. "Controls" is
 * decided by who collects the money (`controlledBy`), never by whether it was
 * cash (`paymentMethod`).
 */

import { BadRequestException } from '@nestjs/common';
import { getMetadataStorage } from 'class-validator';

import { CreateOrderDto } from '../DTO/create-order.dto';
import {
  clampCollecting,
  commissionReversalDelta,
  decideCommission,
  decideStorePayLock,
  roundToCollect,
  type CommissionDecision,
  type ControlledBy,
} from '../utils/commission-model.util';
import { PLATFORM_FOOD_SHARE, SETTLEMENT_THRESHOLD } from '../utils/order-pricing.util';
import {
  assertPaymentMatchesFulfilment,
  resolvePaymentControl,
  SUPPORTED_PAYMENT_METHODS,
} from '../utils/payment-control.util';

const round3 = (value: number): number => parseFloat(value.toFixed(3));

// ─── T0 - payment control ───────────────────────────────────────────────────

/** Every value the create-order DTO lets through, read from its decorators. */
function dtoAcceptedPaymentMethods(): string[] {
  const metadata = getMetadataStorage().getTargetValidationMetadatas(
    CreateOrderDto,
    '',
    true,
    false,
  );
  const isEnum = metadata.find(m => m.propertyName === 'paymentMethod' && m.name === 'isEnum');
  if (!isEnum) {
    throw new Error('CreateOrderDto.paymentMethod has no @IsEnum - this test cannot enumerate it');
  }
  return Object.values(isEnum.constraints[0] as Record<string, string>);
}

describe('resolvePaymentControl', () => {
  it.each([
    ['cash_on_pickup', 'MERCHANT', 'MERCHANT'],
    ['pay_on_delivery', 'TFTW', 'DRIVER'],
    ['online', 'TFTW', 'PAYMENT_GATEWAY'],
  ])('%s is controlled by %s, collected by %s', (method, controlledBy, collector) => {
    expect(resolvePaymentControl(method)).toEqual({ controlledBy, collector });
  });

  it('treats pay-on-delivery as TFTW money although it is cash', () => {
    // The rule this whole table exists for: control follows the collector.
    expect(resolvePaymentControl('pay_on_delivery').controlledBy).toBe('TFTW');
    expect(resolvePaymentControl('cash_on_pickup').controlledBy).toBe('MERCHANT');
  });

  it.each(['stripe', 'paypal', 'apple_pay', 'google_pay', '', undefined, null, 'CASH'])(
    'rejects %p rather than guessing who holds the money',
    method => {
      // Defaulting to MERCHANT would record an unpaid order as a paid cash
      // sale; defaulting to TFTW could settle against money nobody collected.
      expect(() => resolvePaymentControl(method)).toThrow(BadRequestException);
    },
  );

  it('says why in words a customer can read', () => {
    try {
      resolvePaymentControl('stripe');
      throw new Error('expected a rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      const message = String((error as BadRequestException).message);
      expect(message).not.toMatch(/controlledBy|enum|dto|undefined/i);
    }
  });

  it.each(dtoAcceptedPaymentMethods())(
    'places %s explicitly: supported with a control, or rejected',
    method => {
      // A method added to the DTO later fails here until someone decides who
      // collects its money.
      if (SUPPORTED_PAYMENT_METHODS.includes(method)) {
        expect(() => resolvePaymentControl(method)).not.toThrow();
        expect(['TFTW', 'MERCHANT']).toContain(resolvePaymentControl(method).controlledBy);
      } else {
        expect(() => resolvePaymentControl(method)).toThrow(BadRequestException);
      }
    },
  );

  it.each([
    ['cash_on_pickup', 'pickup'],
    ['pay_on_delivery', 'delivery'],
    ['online', 'pickup'],
    ['online', 'delivery'],
  ])('accepts %s with %s', (method, mode) => {
    expect(() =>
      assertPaymentMatchesFulfilment(method, mode as 'pickup' | 'delivery'),
    ).not.toThrow();
  });

  it.each([
    // Cash at the counter on a delivery order: nobody at the counter is the
    // customer, so "the merchant collects" would be false.
    ['cash_on_pickup', 'delivery'],
    // Pay on delivery for a pickup order: no driver exists to collect it.
    ['pay_on_delivery', 'pickup'],
  ])('rejects %s with %s - controlledBy would name the wrong collector', (method, mode) => {
    expect(() => assertPaymentMatchesFulfilment(method, mode as 'pickup' | 'delivery')).toThrow(
      BadRequestException,
    );
  });

  it('supports exactly the three methods the mobile checkout sends', () => {
    expect([...SUPPORTED_PAYMENT_METHODS].sort()).toEqual(
      ['cash_on_pickup', 'online', 'pay_on_delivery'].sort(),
    );
  });
});

// ─── T1 - the commission rule ───────────────────────────────────────────────

type Row = readonly [
  id: string,
  dueBefore: number,
  collectingBefore: number,
  subtotal: number,
  controlledBy: ControlledBy,
  kind: CommissionDecision['kind'],
  accrued: number,
  settled: number,
  merchantAmount: number,
  dueAfter: number,
  collectingAfter: number,
];

/** The worked examples in the two work files, row for row. */
const EXAMPLES: readonly Row[] = [
  ['#1 cash pickup, no balance', 0, 0, 10, 'MERCHANT', 'NORMAL', 1.9, 0, 10, 1.9, 0],
  [
    '#2 cash pickup never settles, however large the balance',
    20,
    0,
    10,
    'MERCHANT',
    'NORMAL',
    1.9,
    0,
    10,
    21.9,
    0,
  ],
  ['#3 online, no balance', 0, 0, 10, 'TFTW', 'NORMAL', 1.9, 0, 10, 1.9, 0],
  ['#4 online, balance under the threshold', 3, 0, 10, 'TFTW', 'NORMAL', 1.9, 0, 10, 4.9, 0],
  [
    '#5 online, one millime under the threshold',
    4.99,
    0,
    10,
    'TFTW',
    'NORMAL',
    1.9,
    0,
    10,
    6.89,
    0,
  ],
  [
    '#6 online opens a round of the whole balance and ends it, its own 19% waits',
    5,
    0,
    10,
    'TFTW',
    'SETTLEMENT',
    1.9,
    5,
    5,
    1.9,
    0,
  ],
  [
    '#7 online settles the whole sale, the round goes on',
    20,
    0,
    10,
    'TFTW',
    'SETTLEMENT',
    1.9,
    10,
    0,
    11.9,
    10,
  ],
  [
    '#8 pay-on-delivery settlement worth exactly the balance',
    57,
    0,
    57,
    'TFTW',
    'SETTLEMENT',
    10.83,
    57,
    0,
    10.83,
    0,
  ],
  ['#9 online with a credit balance', -3, 0, 10, 'TFTW', 'NORMAL', 1.9, 0, 10, -1.1, 0],
  ['#10 pay-on-delivery settles', 5, 0, 10, 'TFTW', 'SETTLEMENT', 1.9, 5, 5, 1.9, 0],
  ['#11 pay-on-delivery under the threshold', 3, 0, 10, 'TFTW', 'NORMAL', 1.9, 0, 10, 4.9, 0],
  [
    '#12 cash pickup with the same balance as #10 does not settle',
    5,
    0,
    10,
    'MERCHANT',
    'NORMAL',
    1.9,
    0,
    10,
    6.9,
    0,
  ],
  // #13 (10 food + 4 delivery fee) is the same call as #3: the fee never
  // reaches this function - `subtotal` is food only. Asserted separately below.
  // Owner, 2026-11-11 (driver-settlement-rounds-and-reports.md), in order:
  [
    '#14 store owes 5.70: an order of 2.00 opens the round and pays the store nothing',
    5.7,
    0,
    2,
    'TFTW',
    'SETTLEMENT',
    0.38,
    2,
    0,
    4.08,
    3.7,
  ],
  [
    '#15 the round goes on under the threshold: an order of 10.00 takes 3.70, the store gets 6.30',
    4.08,
    3.7,
    10,
    'TFTW',
    'SETTLEMENT',
    1.9,
    3.7,
    6.3,
    2.28,
    0,
  ],
  [
    '#16 round over, 2.28 waits: under 5, the store is paid in full',
    2.28,
    0,
    10,
    'TFTW',
    'NORMAL',
    1.9,
    0,
    10,
    4.18,
    0,
  ],
  ['#17 4.18 still under 5', 4.18, 0, 10, 'TFTW', 'NORMAL', 1.9, 0, 10, 6.08, 0],
  ['#18 6.08 opens the next round', 6.08, 0, 10, 'TFTW', 'SETTLEMENT', 1.9, 6.08, 3.92, 1.9, 0],
  [
    '#19 a cash pickup during a round leaves the round, its 19% waits',
    4.08,
    3.7,
    10,
    'MERCHANT',
    'NORMAL',
    1.9,
    0,
    10,
    5.98,
    3.7,
  ],
  [
    '#20 a round larger than the balance is cut to the balance',
    2,
    9,
    10,
    'TFTW',
    'SETTLEMENT',
    1.9,
    2,
    8,
    1.9,
    0,
  ],
  ['#21 a round on a credit balance is no round', -1, 3, 10, 'TFTW', 'NORMAL', 1.9, 0, 10, 0.9, 0],
];

const decide = (row: Row): CommissionDecision =>
  decideCommission({
    subtotal: row[3],
    commissionDue: row[1],
    commissionCollecting: row[2],
    controlledBy: row[4],
  });

describe('decideCommission', () => {
  // One value per case: jest's tuple typing stops short of eleven columns.
  it.each(EXAMPLES.map(row => [row[0], row] as const))('%s', (_id, row) => {
    const [
      ,
      dueBefore,
      collectingBefore,
      ,
      controlledBy,
      kind,
      accrued,
      settled,
      merchantAmount,
      dueAfter,
      collectingAfter,
    ] = row;
    expect(decide(row)).toEqual({
      kind,
      controlledBy,
      accrued,
      settled,
      merchantAmount,
      dueBefore,
      dueAfter,
      collectingBefore: clampCollecting(collectingBefore, dueBefore),
      collectingAfter,
    });
  });

  it('#10 vs #12: same cash, same amount, same balance - only the collector decides', () => {
    const input = { subtotal: 10, commissionDue: 5, commissionCollecting: 0 };
    const tftw = decideCommission({ ...input, controlledBy: 'TFTW' });
    const merchant = decideCommission({ ...input, controlledBy: 'MERCHANT' });

    expect(tftw.kind).toBe('SETTLEMENT');
    expect(merchant.kind).toBe('NORMAL');
  });

  it('never reads the payment method, even when one is passed', () => {
    // A caller that sneaks `paymentMethod` in must not change the outcome:
    // eligibility is controlledBy alone.
    const input = {
      subtotal: 10,
      commissionDue: 5,
      commissionCollecting: 0,
      controlledBy: 'TFTW' as const,
      paymentMethod: 'cash_on_pickup',
    };
    expect(decideCommission(input).kind).toBe('SETTLEMENT');
  });

  it('charges every order its own 19%, a settling one included', () => {
    for (const due of [-10, 0, 4.999, 5, 5.001, 19, 57, 500]) {
      for (const collecting of [0, 1, 50]) {
        for (const subtotal of [0, 0.5, 5, 10, 57]) {
          for (const controlledBy of ['TFTW', 'MERCHANT'] as const) {
            const d = decideCommission({
              subtotal,
              commissionDue: due,
              commissionCollecting: collecting,
              controlledBy,
            });
            expect(d.accrued).toBe(round3(subtotal * PLATFORM_FOOD_SHARE));
          }
        }
      }
    }
  });

  it.each([0, 4.99, 5, 100])('MERCHANT never settles at a balance of %p', due => {
    const d = decideCommission({
      subtotal: 10,
      commissionDue: due,
      commissionCollecting: due > 0 ? due : 0,
      controlledBy: 'MERCHANT',
    });
    expect(d.kind).toBe('NORMAL');
    expect(d.settled).toBe(0);
    expect(d.merchantAmount).toBe(10);
  });

  it('opens a round at exactly the threshold and not one millime below it', () => {
    const at = decideCommission({
      subtotal: 10,
      commissionDue: SETTLEMENT_THRESHOLD,
      commissionCollecting: 0,
      controlledBy: 'TFTW',
    });
    const below = decideCommission({
      subtotal: 10,
      commissionDue: round3(SETTLEMENT_THRESHOLD - 0.001),
      commissionCollecting: 0,
      controlledBy: 'TFTW',
    });

    expect(at.kind).toBe('SETTLEMENT');
    expect(below.kind).toBe('NORMAL');
  });

  it('an open round goes on below the threshold, down to its last millime', () => {
    const d = decideCommission({
      subtotal: 10,
      commissionDue: 0.001,
      commissionCollecting: 0.001,
      controlledBy: 'TFTW',
    });

    expect(d.kind).toBe('SETTLEMENT');
    expect(d.settled).toBe(0.001);
    expect(d.collectingAfter).toBe(0);
  });

  it('accrues 19% of food only - the delivery fee never enters (#13)', () => {
    // 10 TND food + 4 TND delivery: the caller passes pricing.subtotal (10),
    // never pricing.total (14).
    const d = decideCommission({
      subtotal: 10,
      commissionDue: 0,
      commissionCollecting: 0,
      controlledBy: 'TFTW',
    });
    expect(d.accrued).toBe(1.9);
    expect(d.accrued).not.toBe(round3(14 * PLATFORM_FOOD_SHARE));
  });

  it('handles a zero-value sale without anything going negative or the round moving', () => {
    for (const [due, collecting] of [
      [0, 0],
      [10, 0],
      [10, 4],
    ] as const) {
      const d = decideCommission({
        subtotal: 0,
        commissionDue: due,
        commissionCollecting: collecting,
        controlledBy: 'TFTW',
      });
      expect(d.accrued).toBe(0);
      expect(d.settled).toBe(0);
      expect(d.merchantAmount).toBe(0);
      expect(d.kind).toBe('NORMAL');
      expect(d.dueAfter).toBe(due);
      expect(d.collectingAfter).toBe(collecting);
    }
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -5])(
    'reads a corrupt round of %p as no round, never more than is owed',
    collecting => {
      const d = decideCommission({
        subtotal: 10,
        commissionDue: 3,
        commissionCollecting: collecting,
        controlledBy: 'TFTW',
      });
      expect(d.settled).toBeLessThanOrEqual(3);
      expect(d.collectingAfter).toBeGreaterThanOrEqual(0);
      expect(d.collectingAfter).toBeLessThanOrEqual(Math.max(d.dueAfter, 0));
    },
  );

  it('rounds the accrual to the millime', () => {
    // 7.35 * 0.19 = 1.3965 exactly; 1.3965 in IEEE 754 sits either side of the
    // half - whatever it does, the result has at most 3 decimals.
    const d = decideCommission({
      subtotal: 7.35,
      commissionDue: 0,
      commissionCollecting: 0,
      controlledBy: 'TFTW',
    });
    expect(d.accrued).toBe(round3(d.accrued));
  });
});

describe('clampCollecting', () => {
  it.each([
    [3, 5, 3],
    [9, 5, 5],
    [-1, 5, 0],
    [3, -2, 0],
    [Number.NaN, 5, 0],
    [2.0004, 5, 2],
  ])('collecting %p with a balance of %p is %p', (collecting, due, expected) => {
    expect(clampCollecting(collecting, due)).toBe(expected);
  });
});

// ─── The driver's figure, locked at accept ──────────────────────────────────

describe('roundToCollect', () => {
  it.each([
    ['an open round, whatever the balance', 8, 2, 2],
    ['no round, a balance at the threshold opens one of all of it', SETTLEMENT_THRESHOLD, 0, 5],
    ['no round, one millime below the threshold: none', 4.999, 0, 0],
    ['a round larger than the balance is read clamped', 3, 9, 3],
    ['a credit: none', -2, 0, 0],
    ['a corrupt round reads as none', 6, Number.NaN, 6],
  ])('%s', (_label, due, collecting, expected) => {
    expect(roundToCollect(due, collecting)).toBe(expected);
  });
});

/**
 * Owner, 2026-11-12: the store owes 5.500 (a round opens). An order of 4.500
 * pays the store nothing; the next one, of 10.000, pays 9.000, because the
 * last 1.000 of the round goes to the settlement. Driven through both the lock
 * at accept and the decision at pickup, so the two cannot disagree.
 */
describe('decideStorePayLock', () => {
  const lock = (over: Partial<Parameters<typeof decideStorePayLock>[0]> = {}) =>
    decideStorePayLock({
      subtotal: 10,
      commissionDue: 5.5,
      commissionCollecting: 0,
      reserved: 0,
      controlledBy: 'TFTW',
      ...over,
    });

  it.each([
    ['owner #1: a 4.500 order inside a 5.500 round pays nothing', 4.5, 0, 0, 4.5],
    ['owner #2: 1.000 left, a 10.000 order pays 9.000', 10, 4.5, 9, 1],
    ['the round all held by other drivers: the whole subtotal', 10, 5.5, 10, 0],
    ['more held than the round (a refund shrank it): the whole subtotal', 10, 7, 10, 0],
    ['an order the size of what is left takes all of it', 1, 4.5, 0, 1],
  ])('%s', (_label, subtotal, reserved, payStore, settlement) => {
    expect(lock({ subtotal, reserved })).toEqual({ payStore, settlement });
  });

  it('reads an open round, not the whole balance', () => {
    expect(lock({ commissionDue: 8, commissionCollecting: 2 })).toEqual({
      payStore: 8,
      settlement: 2,
    });
  });

  it('below the threshold with no round open: the whole subtotal', () => {
    expect(lock({ commissionDue: 4.999 })).toEqual({ payStore: 10, settlement: 0 });
  });

  it('a merchant-controlled order never settles', () => {
    expect(lock({ controlledBy: 'MERCHANT' })).toEqual({ payStore: 10, settlement: 0 });
  });

  it('quotes to the millime and never below zero', () => {
    expect(lock({ subtotal: 10.12345, reserved: -3 })).toEqual({
      payStore: 4.623,
      settlement: 5.5,
    });
    expect(lock({ subtotal: Number.NaN })).toEqual({ payStore: 0, settlement: 0 });
  });

  it('pickup settles exactly the lock, so the store is paid what the driver was shown', () => {
    // Two drivers on one store: A locks first, B is quoted what A left.
    const a = lock({ subtotal: 4.5 });
    const b = lock({ subtotal: 10, reserved: a.settlement });

    // Either pickup order gives each driver his figure and ends the round.
    for (const [first, second, firstSub, secondSub] of [
      [a, b, 4.5, 10],
      [b, a, 10, 4.5],
    ] as const) {
      const one = decideCommission({
        subtotal: firstSub,
        commissionDue: 5.5,
        commissionCollecting: 0,
        controlledBy: 'TFTW',
        lockedSettlement: first.settlement,
      });
      const two = decideCommission({
        subtotal: secondSub,
        commissionDue: one.dueAfter,
        commissionCollecting: one.collectingAfter,
        controlledBy: 'TFTW',
        lockedSettlement: second.settlement,
      });
      expect([one.merchantAmount, two.merchantAmount]).toEqual([first.payStore, second.payStore]);
      expect(two.collectingAfter).toBe(0);
    }
  });
});

describe('decideCommission with a lock', () => {
  const decideLocked = (
    lockedSettlement: number,
    over: Partial<Parameters<typeof decideCommission>[0]> = {},
  ) =>
    decideCommission({
      subtotal: 10,
      commissionDue: 5.5,
      commissionCollecting: 5.5,
      controlledBy: 'TFTW',
      lockedSettlement,
      ...over,
    });

  it('a lock of 0 pays the store everything even with a round open', () => {
    const d = decideLocked(0);
    expect(d).toMatchObject({ kind: 'NORMAL', settled: 0, merchantAmount: 10 });
    expect(d.collectingAfter).toBe(5.5);
  });

  it('a lock larger than the round left (a refund shrank it) still settles the lock', () => {
    const d = decideLocked(4, { commissionDue: 1.5, commissionCollecting: 1.5 });
    expect(d).toMatchObject({ kind: 'SETTLEMENT', settled: 4, merchantAmount: 6 });
    // The round ends at 0, never below; the balance goes to a credit.
    expect(d.collectingAfter).toBe(0);
    expect(d.dueAfter).toBe(round3(1.5 - 4 + 10 * PLATFORM_FOOD_SHARE));
  });

  it('settles a lock even when no round is open any more', () => {
    const d = decideLocked(2, { commissionDue: 0, commissionCollecting: 0 });
    expect(d).toMatchObject({ kind: 'SETTLEMENT', settled: 2, merchantAmount: 8 });
    expect(d.collectingAfter).toBe(0);
  });

  it('never settles more than the subtotal', () => {
    expect(decideLocked(12)).toMatchObject({ settled: 10, merchantAmount: 0 });
  });

  it('a merchant-controlled order ignores a lock', () => {
    expect(decideLocked(3, { controlledBy: 'MERCHANT' })).toMatchObject({
      kind: 'NORMAL',
      settled: 0,
    });
  });

  it.each([-1, Number.NaN])('a lock of %p reads as 0', value => {
    expect(decideLocked(value)).toMatchObject({ kind: 'NORMAL', settled: 0 });
  });
});

// ─── Refunds ────────────────────────────────────────────────────────────────

describe('commissionReversalDelta', () => {
  const decisionFor = (id: string): CommissionDecision => {
    const row = EXAMPLES.find(r => r[0].startsWith(`${id} `));
    if (!row) {
      throw new Error(`no example ${id}`);
    }
    return decide(row);
  };

  it.each([
    ['R1 full refund of a NORMAL sale takes its accrual back', '#1', 1, -1.9, 0],
    ['R2 full refund of a settlement restores the debt, less its own 19%', '#6', 1, 3.1, 5],
    ['R3 full refund of a partial settlement restores exactly what it took', '#7', 1, 8.1, 20],
    ['R4 half refund of a settlement restores half', '#6', 0.5, 1.55, 3.45],
  ])('%s', (_label, id, ratio, delta, dueAfterRefund) => {
    const d = decisionFor(id);
    expect(commissionReversalDelta(d, ratio)).toBe(delta);
    expect(round3(d.dueAfter + commissionReversalDelta(d, ratio))).toBe(dueAfterRefund);
  });

  it.each([0, -1, Number.NaN])('treats a refund ratio of %p as no refund', ratio => {
    expect(commissionReversalDelta(decisionFor('#6'), ratio)).toBe(0);
  });

  it('caps the ratio at a full refund', () => {
    expect(commissionReversalDelta(decisionFor('#6'), 3)).toBe(3.1);
  });
});

// ─── Invariants over a long run ─────────────────────────────────────────────

/** Deterministic PRNG so a failure reproduces exactly. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('the model over 10,000 mixed sales', () => {
  const random = mulberry32(20261111);
  const METHODS = ['cash_on_pickup', 'pay_on_delivery', 'online'] as const;

  let due = 0;
  let collecting = 0;
  let sumBalanceDelta = 0;
  let standingSubtotal = 0;
  let sumAccrued = 0;
  let sumSettled = 0;
  let sumReversed = 0;
  let roundsEnded = 0;
  const applied: CommissionDecision[] = [];
  const violations: string[] = [];

  for (let i = 0; i < 10_000; i++) {
    // 5% of events refund an earlier sale in full.
    if (applied.length > 0 && random() < 0.05) {
      const index = Math.floor(random() * applied.length);
      const refunded = applied.splice(index, 1)[0] as CommissionDecision;
      const delta = commissionReversalDelta(refunded, 1);
      due = round3(due + delta);
      // As CommissionService.reverseForOrder: the round never exceeds the balance.
      collecting = clampCollecting(collecting, due);
      sumBalanceDelta = round3(sumBalanceDelta + delta);
      sumReversed = round3(sumReversed + delta);
      standingSubtotal = round3(
        standingSubtotal - round3(refunded.merchantAmount + refunded.settled),
      );
      continue;
    }

    const subtotal = round3(1 + Math.floor(random() * 58) * 0.5); // 1.0 .. 29.5
    const method = METHODS[Math.floor(random() * METHODS.length)] as (typeof METHODS)[number];
    const { controlledBy } = resolvePaymentControl(method);
    const d = decideCommission({
      subtotal,
      commissionDue: due,
      commissionCollecting: collecting,
      controlledBy,
    });

    const check = (ok: boolean, what: string) => {
      if (!ok) {
        violations.push(`event ${i}: ${what} ${JSON.stringify(d)}`);
      }
    };
    const roundBefore =
      d.collectingBefore > 0
        ? d.collectingBefore
        : d.dueBefore >= SETTLEMENT_THRESHOLD
          ? d.dueBefore
          : 0;
    check(d.dueBefore === due, 'dueBefore is the running balance');
    check(d.collectingBefore === collecting, 'collectingBefore is the running round');
    check(
      round3(d.merchantAmount + d.settled) === subtotal,
      'merchantAmount + settled == subtotal',
    );
    check(d.settled <= subtotal, 'settled <= subtotal');
    check(d.accrued === round3(subtotal * PLATFORM_FOOD_SHARE), 'every order pays its 19%');
    check(d.dueAfter === round3(d.dueBefore + d.accrued - d.settled), 'dueAfter arithmetic');
    check(d.kind !== 'SETTLEMENT' || d.controlledBy === 'TFTW', 'only TFTW settles');
    check(d.kind !== 'SETTLEMENT' || roundBefore > 0, 'settles only in a round');
    check(d.settled <= roundBefore, 'never settles more than the round');
    check(
      d.kind === 'SETTLEMENT' || roundBefore === 0 || controlledBy === 'MERCHANT',
      'a TFTW order in a round settles',
    );
    check(
      d.collectingAfter >= 0 && d.collectingAfter <= Math.max(d.dueAfter, 0),
      '0 <= round <= balance',
    );
    check(
      d.kind !== 'SETTLEMENT' || d.collectingAfter === round3(roundBefore - d.settled),
      'the round shrinks by what it settled',
    );
    check(d.kind !== 'NORMAL' || d.merchantAmount === subtotal, 'NORMAL pays in full');
    check(controlledBy === 'TFTW' || d.settled === 0, 'merchant-collected cash never settles');

    if (d.collectingBefore > 0 && d.collectingAfter === 0) {
      roundsEnded += 1;
    }
    due = d.dueAfter;
    collecting = d.collectingAfter;
    sumBalanceDelta = round3(sumBalanceDelta + d.accrued - d.settled);
    sumAccrued = round3(sumAccrued + d.accrued);
    sumSettled = round3(sumSettled + d.settled);
    standingSubtotal = round3(standingSubtotal + subtotal);
    applied.push(d);
  }

  it('holds every per-order invariant after every event', () => {
    expect(violations).toEqual([]);
  });

  it('conserves the balance: it is exactly the sum of its movements', () => {
    expect(due).toBe(sumBalanceDelta);
    expect(due).toBe(round3(sumAccrued - sumSettled + sumReversed));
  });

  it('earns 19% of every sale still standing, to rounding', () => {
    const standingAccrued = applied.reduce((sum, d) => sum + d.accrued, 0);
    // Per-order rounding: at most half a millime per order.
    const tolerance = applied.length * 0.0005;
    expect(Math.abs(standingAccrued - standingSubtotal * PLATFORM_FOOD_SHARE)).toBeLessThanOrEqual(
      tolerance,
    );
  });

  it('actually exercised every path it claims to cover', () => {
    // A run that never settled, or never saw cash, would pass the invariants
    // vacuously.
    expect(applied.some(d => d.kind === 'SETTLEMENT')).toBe(true);
    expect(applied.some(d => d.kind === 'SETTLEMENT' && d.merchantAmount > 0)).toBe(true);
    expect(applied.some(d => d.kind === 'SETTLEMENT' && d.merchantAmount === 0)).toBe(true);
    expect(
      applied.some(
        d =>
          d.kind === 'SETTLEMENT' && d.collectingBefore > 0 && d.dueBefore < SETTLEMENT_THRESHOLD,
      ),
    ).toBe(true);
    expect(applied.some(d => d.controlledBy === 'MERCHANT' && d.collectingBefore > 0)).toBe(true);
    expect(roundsEnded).toBeGreaterThan(0);
    expect(sumReversed).not.toBe(0);
  });
});
