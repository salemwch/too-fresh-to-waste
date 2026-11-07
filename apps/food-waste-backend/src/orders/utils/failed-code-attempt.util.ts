import { Types, type Model } from 'mongoose';

import type { OrderDocument } from '../schemas/order.schema';

/** Wrong handover codes an order takes before it locks; support unlocks it. */
export const MAX_FAILED_CODE_ATTEMPTS = 5;

/** What one counted wrong code left on the order, or null when nothing was counted. */
export interface FailedCodeAttempt {
  attempts: number;
  locked: boolean;
}

/**
 * Whether the order is locked once `recordFailedCodeAttempt` has answered:
 * this attempt reached the lock, or nothing was counted because another attempt
 * locked the order after the caller read it. Either way the caller answers
 * "locked", not "wrong code": the code can no longer be tried.
 */
export const isLockedAfterAttempt = (counted: FailedCodeAttempt | null): boolean =>
  counted === null || counted.locked;

/**
 * Counts one wrong handover code on an order, and locks it on the fifth, in
 * ONE update - for the pickup code (`OrdersService.confirmPickup`) and the
 * delivery code (`DriverCashService.onDelivered`) alike.
 *
 * It was a read followed by a write: concurrent wrong codes all read the same
 * count and each wrote count + 1, so a burst of guesses was undercounted and
 * the lock could be skipped. An update pipeline increments and decides the
 * lock on the incremented value in the same document write. A locked order is
 * not matched, so a code sent after the lock counts nothing more.
 *
 * Callers count only after their own ownership checks: a stranger's guesses
 * must never lock someone else's order.
 */
export async function recordFailedCodeAttempt(
  orderModel: Model<OrderDocument>,
  orderId: string | Types.ObjectId,
): Promise<FailedCodeAttempt | null> {
  const attempts = { $add: [{ $ifNull: ['$failedPickupAttempts', 0] }, 1] };
  const locks = { $gte: ['$failedPickupAttempts', MAX_FAILED_CODE_ATTEMPTS] };
  const updated = await orderModel
    .findOneAndUpdate(
      { _id: new Types.ObjectId(orderId.toString()), pickupLocked: { $ne: true } },
      [
        { $set: { failedPickupAttempts: attempts, lastFailedPickupAt: '$$NOW' } },
        {
          $set: {
            pickupLocked: locks,
            pickupLockedAt: { $cond: [locks, '$$NOW', '$pickupLockedAt'] },
            pickupLockedReason: {
              $cond: [
                locks,
                {
                  $concat: [
                    'Locked after ',
                    { $toString: '$failedPickupAttempts' },
                    ' failed code attempts',
                  ],
                },
                '$pickupLockedReason',
              ],
            },
          },
        },
      ],
      { new: true, projection: { failedPickupAttempts: 1, pickupLocked: 1 } },
    )
    .lean<{ failedPickupAttempts?: number; pickupLocked?: boolean }>()
    .exec();

  if (!updated) {
    return null;
  }
  return {
    attempts: updated.failedPickupAttempts ?? 0,
    locked: updated.pickupLocked === true,
  };
}
