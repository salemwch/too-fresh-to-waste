import type { ClientSession, Model, Types } from 'mongoose';

import type { OfferDocument } from '../../offers/schemas/offer.schema';
import {
  syncSoldOutStatus,
  type SoldOutTransition,
} from '../../offers/utils/offer-stock-status.util';

// Part of this module's answer (`releaseReservation`), for the callers that
// may not import offers directly (payments).
export type { SoldOutTransition };

/**
 * Offer stock moves that end an order's reservation.
 *
 * Every order reserves its quantity at creation (`reservedQuantity += q`), and
 * that reservation must end exactly once, in one of two ways:
 *
 * - the sale completes (pickup confirmed, delivery made, or a failed delivery
 *   whose food was lost and whose sale stands): reserved -> sold
 * - it does not (cancelled, expired, food returned to the merchant):
 *   reserved -> available again
 *
 * "Exactly once" is the caller's job, not this file's: call these only inside
 * the transaction whose status-filtered claim moved the order out of a
 * reserving status, so a retried, duplicate or concurrent request finds no
 * order to claim and never reaches them. Updates run one at a time because a
 * transaction's operations share one session.
 */

export interface StockLine {
  offerId: Types.ObjectId;
  quantity: number;
}

/** Reserved -> sold. Availability does not change, so neither does the offer status. */
export async function moveReservedToSold(
  offerModel: Model<OfferDocument>,
  items: readonly StockLine[],
  session: ClientSession,
): Promise<void> {
  for (const item of items) {
    await offerModel.updateOne(
      { _id: item.offerId },
      { $inc: { reservedQuantity: -item.quantity, soldQuantity: item.quantity } },
      { session },
    );
  }
}

/** Reserved -> available, reopening a SOLD_OUT offer that has stock again. */
export async function releaseReservation(
  offerModel: Model<OfferDocument>,
  items: readonly StockLine[],
  session: ClientSession,
): Promise<SoldOutTransition[]> {
  const released: (OfferDocument | null)[] = [];
  for (const item of items) {
    released.push(
      await offerModel.findByIdAndUpdate(
        item.offerId,
        { $inc: { reservedQuantity: -item.quantity } },
        { session, new: true },
      ),
    );
  }
  const transitions = await syncSoldOutStatus(offerModel, released, session);
  return transitions;
}
