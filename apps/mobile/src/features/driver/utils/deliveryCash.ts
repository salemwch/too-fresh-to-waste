/**
 * A delivery that failed after pickup - the client side of the delivery money
 * model (`.claude/work/commission-settlement-model.md`, "Driver cash").
 *
 * The backend computes and freezes every figure (`order.driverInstruction`).
 * The app never computes money. At the door the driver types only the
 * customer's code (a driver always collects the full amount, owner rule
 * 2026-11-04); when the delivery cannot finish, the reason and what happened
 * to the food decide the ledger, and these are the rules for them.
 */

export const FAILURE_REASONS = [
  'CUSTOMER_REFUSED',
  'CUSTOMER_UNREACHABLE',
  'CUSTOMER_UNAVAILABLE',
  'MERCHANT_FAULT',
  'DRIVER_FAULT',
] as const;

export type DeliveryFailureReason = (typeof FAILURE_REASONS)[number];

const RECOVERIES = ['RECOVERABLE_PENDING', 'RETURNED_TO_MERCHANT', 'UNRECOVERABLE'] as const;

export type DeliveryRecovery = (typeof RECOVERIES)[number];

/**
 * The merchant cannot keep money for food they failed to supply, so a
 * merchant-fault failure has one possible outcome. Mirrors the backend rule
 * (`DriverCashService.onFailed`), which rejects anything else.
 */
export function allowedRecoveries(reason: DeliveryFailureReason): readonly DeliveryRecovery[] {
  return reason === 'MERCHANT_FAULT' ? ['RETURNED_TO_MERCHANT'] : RECOVERIES;
}

/** "Not decided yet" books no loss; an admin resolves it later. */
export function defaultRecovery(reason: DeliveryFailureReason): DeliveryRecovery {
  return reason === 'MERCHANT_FAULT' ? 'RETURNED_TO_MERCHANT' : 'RECOVERABLE_PENDING';
}
