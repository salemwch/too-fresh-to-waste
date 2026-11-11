import { PLATFORM_FOOD_SHARE, SETTLEMENT_THRESHOLD } from './order-pricing.util';

import type { ControlledBy } from './payment-control.util';

export type { ControlledBy } from './payment-control.util';

/**
 * The commission-settlement rule. Source of truth:
 * `.claude/work/commission-settlement-model.md`, amended by
 * `.claude/work/driver-settlement-rounds-and-reports.md` (2026-11-11); every
 * worked example in them is a row in `orders/__tests__/commission-model.spec.ts`.
 *
 * Every order accrues its own 19% to the establishment's `commissionDue`.
 * The debt is collected in **rounds**, through orders whose payment TFTW holds
 * (the driver pays the store in cash, or TFTW holds an online payment):
 *
 * - A round opens when the balance before an order reaches the threshold, and
 *   takes the whole balance at that moment (`commissionCollecting`).
 * - While a round is open, every TFTW-controlled order settles
 *   `min(round left, subtotal)`, whatever its size; the merchant is paid the
 *   rest. The round ends when it reaches 0.
 * - The 19% accrued meanwhile waits outside the round (`due - collecting`) and
 *   is the balance once the round ends; it opens a new round only when it
 *   reaches the threshold again.
 *
 * - **NORMAL** - nothing settled: the merchant is paid the full subtotal.
 * - **SETTLEMENT** - part of the subtotal settled the round.
 *
 * Deliberately takes no payment method: eligibility is `controlledBy` alone,
 * so it cannot be read from "was it cash".
 */

export type CommissionKind = 'NORMAL' | 'SETTLEMENT';

export interface CommissionInput {
  /** `order.pricing.subtotal` - food only, never `pricing.total`. */
  subtotal: number;
  /** The establishment's balance before this order. May be negative (credit). */
  commissionDue: number;
  /**
   * The part of `commissionDue` an open round is still collecting (0 when no
   * round is open). Read as `0 <= collecting <= max(due, 0)`; anything outside
   * is clamped, so a corrupt value can never collect more than is owed.
   */
  commissionCollecting: number;
  controlledBy: ControlledBy;
}

export interface CommissionDecision {
  kind: CommissionKind;
  controlledBy: ControlledBy;
  /** This order's 19%. */
  accrued: number;
  /** Balance recovered from this order. 0 on a NORMAL. */
  settled: number;
  /** What the merchant is paid for this order: `subtotal - settled`. */
  merchantAmount: number;
  dueBefore: number;
  dueAfter: number;
  /** The open round before this order (0: none). */
  collectingBefore: number;
  /** The round left after this order (0: none, or it just ended). */
  collectingAfter: number;
}

/** TND is quoted to the millime. */
const round3 = (value: number): number => parseFloat(value.toFixed(3));

const finiteOrZero = (value: number): number => (Number.isFinite(value) ? value : 0);

/** `0 <= collecting <= max(due, 0)`: a round never exceeds what is owed. */
export function clampCollecting(collecting: number, due: number): number {
  return round3(Math.min(Math.max(finiteOrZero(collecting), 0), Math.max(finiteOrZero(due), 0)));
}

export function decideCommission(input: CommissionInput): CommissionDecision {
  const subtotal = Math.max(0, round3(finiteOrZero(input.subtotal)));
  const dueBefore = round3(finiteOrZero(input.commissionDue));
  const collectingBefore = clampCollecting(input.commissionCollecting, dueBefore);
  const { controlledBy } = input;
  const accrued = round3(subtotal * PLATFORM_FOOD_SHARE);

  /*
   * An open round goes on whatever the balance; otherwise the balance before
   * the order must reach the threshold. A zero-value sale has nothing to settle
   * with, so it is NORMAL - "SETTLEMENT with settled 0" would break the
   * invariant that a settlement always recovers something.
   */
  const round =
    collectingBefore > 0 ? collectingBefore : dueBefore >= SETTLEMENT_THRESHOLD ? dueBefore : 0;
  const settles = controlledBy === 'TFTW' && round > 0 && subtotal > 0;

  if (settles) {
    const settled = round3(Math.min(round, subtotal));
    return {
      kind: 'SETTLEMENT',
      controlledBy,
      accrued,
      settled,
      merchantAmount: round3(subtotal - settled),
      dueBefore,
      dueAfter: round3(dueBefore - settled + accrued),
      collectingBefore,
      collectingAfter: round3(round - settled),
    };
  }

  return {
    kind: 'NORMAL',
    controlledBy,
    accrued,
    settled: 0,
    merchantAmount: subtotal,
    dueBefore,
    dueAfter: round3(dueBefore + accrued),
    // A merchant-collected sale during a round leaves the round as it was.
    collectingBefore,
    collectingAfter: collectingBefore,
  };
}

/**
 * How a refund moves `commissionDue`: the refunded share of this order's
 * accrual leaves the balance, and the refunded share of what it settled comes
 * back (as waiting debt; the round is clamped to the new balance by the
 * caller).
 *
 * @param refundRatio 1 for a full refund, `refunded / subtotal` for a partial.
 *        Non-finite or non-positive means no refund; above 1 is capped at 1.
 */
export function commissionReversalDelta(
  decision: Pick<CommissionDecision, 'accrued' | 'settled'>,
  refundRatio: number,
): number {
  if (!Number.isFinite(refundRatio) || refundRatio <= 0) {
    return 0;
  }
  const ratio = Math.min(refundRatio, 1);
  return round3((decision.settled - decision.accrued) * ratio);
}
