/**
 * Raw order documents for the "a delivered order counts like a picked-up one"
 * specs (`.claude/work/order-handover-code.md`, finding 7). One builder per
 * outcome, so every reader is held to the same three cases:
 *
 * - a pickup that ended PICKED_UP (`pickedUpAt`), paid;
 * - a delivery that ended DELIVERED (`deliveredAt`), paid: since the handover
 *   work a delivered cash order is PAID at the door, as an online one already
 *   was, so every fulfilled order carries PAID;
 * - a delivery that has not reached the customer (CONFIRMED, DRIVER_ASSIGNED,
 *   OUT_FOR_DELIVERY) or never will (CANCELLED), also seeded PAID, the way an
 *   online delivery is paid before it leaves the shop: status alone must keep
 *   it out.
 *
 * Inserted through `collection.insertMany`, so they skip schema validation;
 * `orderNumber` and `pickupDetails.qrCode` carry unique indexes, so each
 * document gets its own values.
 */
import { Types } from 'mongoose';

import { OrderStatus, PaymentStatus } from '../../src/orders/schemas/order.schema';

export const UNDELIVERED_DELIVERY_STATUSES = [
  OrderStatus.CONFIRMED,
  OrderStatus.DRIVER_ASSIGNED,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.CANCELLED,
] as const;

export type FulfilmentKind =
  'picked_up' | 'delivered' | (typeof UNDELIVERED_DELIVERY_STATUSES)[number];

/** Every case, fulfilled first: what a `describe.each` over the readers walks. */
export const FULFILMENT_KINDS: readonly FulfilmentKind[] = [
  'picked_up',
  'delivered',
  ...UNDELIVERED_DELIVERY_STATUSES,
];

/** Whether the food reached the customer: the cases every reader must count. */
export const isFulfilledKind = (kind: FulfilmentKind): boolean =>
  kind === 'picked_up' || kind === 'delivered';

export interface FulfilmentOrderInput {
  kind: FulfilmentKind;
  merchantId: Types.ObjectId;
  establishmentId: Types.ObjectId;
  customerId: Types.ObjectId;
  /** Bags in the single item line. */
  quantity: number;
  /** Order date; the completion time is one hour later. */
  createdAt: Date;
  offerId?: Types.ObjectId;
}

let sequence = 0;

const HOUR_MS = 60 * 60 * 1000;
const UNIT_PRICE = 5;

export function fulfilmentOrder(input: FulfilmentOrderInput): Record<string, unknown> {
  sequence += 1;
  const tag = `${new Types.ObjectId().toHexString()}-${sequence}`;
  const completedAt = new Date(input.createdAt.getTime() + HOUR_MS);
  const isPickup = input.kind === 'picked_up';
  const subtotal = input.quantity * UNIT_PRICE;
  const deliveryFee = isPickup ? 0 : 3;

  return {
    orderNumber: `ORD-FULFIL-${tag}`,
    merchantId: input.merchantId,
    establishmentId: input.establishmentId,
    customerId: input.customerId,
    deliveryMode: isPickup ? 'pickup' : 'delivery',
    status: isPickup
      ? OrderStatus.PICKED_UP
      : input.kind === 'delivered'
        ? OrderStatus.DELIVERED
        : input.kind,
    paymentStatus: PaymentStatus.PAID,
    paymentDetails: { method: isPickup ? 'cash_on_pickup' : 'pay_on_delivery' },
    isDeleted: false,
    items: [
      {
        offerId: input.offerId ?? new Types.ObjectId(),
        offerTitle: 'Surprise bag',
        quantity: input.quantity,
        originalPrice: UNIT_PRICE * 2,
        unitPrice: UNIT_PRICE,
        totalPrice: subtotal,
      },
    ],
    pricing: {
      subtotal,
      discountAmount: 0,
      taxAmount: 0,
      deliveryFee,
      total: subtotal + deliveryFee,
    },
    pickupDetails: { pickupCode: '0000', qrCode: `QR-FULFIL-${tag}` },
    createdAt: input.createdAt,
    updatedAt: completedAt,
    ...(isPickup ? { pickedUpAt: completedAt } : {}),
    ...(input.kind === 'delivered' ? { deliveredAt: completedAt } : {}),
  };
}
