import type { ClientSession, Model, Types } from 'mongoose';

import { OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';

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

export type SoldOutTransition = { offerId: Types.ObjectId; to: OfferStatus; available: number };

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

/**
 * ACTIVE -> SOLD_OUT when nothing is left, SOLD_OUT -> ACTIVE when stock comes
 * back. Mongoose pre-save hooks do not run for findByIdAndUpdate, so this must
 * follow every $inc that changes availability.
 */
export async function syncSoldOutStatus(
  offerModel: Model<OfferDocument>,
  offers: readonly (OfferDocument | null)[],
  session?: ClientSession,
): Promise<SoldOutTransition[]> {
  const transitions: SoldOutTransition[] = [];
  const options = session ? { session } : {};
  for (const offer of offers) {
    if (!offer) {
      continue;
    }
    const available = offer.totalQuantity - offer.reservedQuantity - offer.soldQuantity;
    const to =
      available <= 0 && offer.status === OfferStatus.ACTIVE
        ? OfferStatus.SOLD_OUT
        : available > 0 && offer.status === OfferStatus.SOLD_OUT
          ? OfferStatus.ACTIVE
          : null;
    if (to) {
      await offerModel.findByIdAndUpdate(offer._id, { status: to }, options);
      transitions.push({ offerId: offer._id as Types.ObjectId, to, available });
    }
  }
  return transitions;
}
