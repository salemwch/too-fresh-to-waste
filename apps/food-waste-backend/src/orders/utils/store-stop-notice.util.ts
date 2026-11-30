import type { Types } from 'mongoose';

import { PaymentStatus } from '../schemas/order.schema';

/** One order a platform cancellation ended: who to tell, and whether money goes back. */
export interface StoreStopCancellation {
  orderId: string;
  orderNumber: string;
  customerId: string;
  merchantId: string;
  /** A payment was refunded (or its refund case opened); false for cash orders. */
  refunded: boolean;
  /** The driver the cancellation unassigned (a DRIVER_ASSIGNED order); absent otherwise. */
  driverId?: string | undefined;
}

/** A notice still owed, read across stores: the store names it. */
export interface PendingStoreStopNotice extends StoreStopCancellation {
  establishmentId: string;
}

/**
 * How long a run holds the claim of one order's notice (`storeStopNoticeClaimedAt`).
 * Longer than any run takes to queue one order's few jobs; a run that
 * crashed holding it delays that notice by at most this much.
 */
export const STORE_STOP_NOTICE_LEASE_MS = 10 * 60 * 1000;

/** The stored fields of a cancelled order that say who to tell about it. */
export interface StoreStopNoticeSource {
  _id: Types.ObjectId;
  orderNumber: string;
  customerId: Types.ObjectId | string;
  merchantId: Types.ObjectId | string;
  paymentStatus?: string | null | undefined;
  cancelledAt?: Date | null | undefined;
  driverUnassignments?:
    | ReadonlyArray<{ driverId: Types.ObjectId | string; at?: Date | null | undefined }>
    | null
    | undefined;
}

/**
 * Payment states a store-stop cancellation leaves on an order whose money
 * goes back: a Konnect refund case opened (REFUND_PENDING), or a payment
 * refunded through the refund service (REFUNDED, written in the same
 * transaction). Every other state (a cash order, an online order never paid)
 * had nothing to refund.
 */
const REFUNDED_STATES: ReadonlySet<string> = new Set([
  PaymentStatus.REFUND_PENDING,
  PaymentStatus.REFUNDED,
]);

/**
 * Who to tell about an order a store stop cancelled, read from the stored
 * order rather than from the run that cancelled it, so a run that crashed
 * before telling anyone can be finished by the next one.
 *
 * The driver is the one the cancellation itself unassigned: its entry in
 * `driverUnassignments` carries the cancellation's own instant
 * (`cancelledAt`), which tells it apart from a driver an earlier timeout or
 * drop released before the stop.
 */
export function storeStopNoticeOf(order: StoreStopNoticeSource): StoreStopCancellation {
  const cancelledAt = order.cancelledAt?.getTime();
  const released =
    cancelledAt === undefined
      ? undefined
      : order.driverUnassignments?.find(entry => entry.at?.getTime() === cancelledAt);
  return {
    orderId: order._id.toString(),
    orderNumber: order.orderNumber,
    customerId: String(order.customerId),
    merchantId: String(order.merchantId),
    refunded: REFUNDED_STATES.has(order.paymentStatus ?? ''),
    ...(released ? { driverId: String(released.driverId) } : {}),
  };
}
