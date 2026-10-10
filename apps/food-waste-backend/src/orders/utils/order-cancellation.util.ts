import { BadRequestException, ConflictException } from '@nestjs/common';
import type { ClientSession, Model, Types } from 'mongoose';

import { appError } from '../../common/errors';
import { OrderStatus, type OrderDocument } from '../schemas/order.schema';

/**
 * Ordinary cancellation ends at the driver's pickup from the merchant.
 *
 * Once an order is OUT_FOR_DELIVERY the driver holds the food and has paid the
 * merchant from the TFTW float, and the commission is applied. Cancelling it
 * would leave that payment and the driver's cash record unsettled, so the only
 * way to end it short of delivery is the failed-delivery workflow
 * (DriverCashService.onFailed: reason + recovery), which settles cash, stock
 * and commission together. See "Failed deliveries" in
 * `.claude/work/commission-settlement-model.md`.
 */
export function assertCancellableBeforePickup(status: OrderStatus): void {
  if (status === OrderStatus.OUT_FOR_DELIVERY) {
    throw new ConflictException(appError('ORDER_OUT_FOR_DELIVERY'));
  }
}

/**
 * The status claim that makes a cancellation happen once. It filters on the
 * status the caller read, so a pickup by the driver, a delivery, an expiry or a
 * second cancellation that landed in between wins, and the caller's
 * transaction aborts - taking every stock release already made inside it.
 *
 * When the claim loses because the driver collected the food in the meantime,
 * the caller gets the same conflict it would have got had it read the order a
 * moment later.
 */
export async function claimCancellation(
  orderModel: Model<OrderDocument>,
  order: { _id: Types.ObjectId | string; status: OrderStatus },
  update: Record<string, unknown>,
  session: ClientSession,
): Promise<void> {
  const claimed = await orderModel.findOneAndUpdate(
    { _id: order._id, status: order.status },
    update,
    { session, projection: { _id: 1 } },
  );
  if (claimed) {
    return;
  }
  const current = await orderModel.findById(order._id).select('status').session(session).lean();
  if (current) {
    assertCancellableBeforePickup(current.status);
  }
  throw new BadRequestException(appError('ORDER_NOT_CANCELLABLE'));
}
