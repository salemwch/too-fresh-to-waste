import {
  OrderStatus,
  PaymentStatus,
  DEFAULT_CURRENCY,
  PICKUP_CODE_PATTERN,
  ORDER_CANCELLATION_CODES,
  type OrderCancellationCode,
} from '@foodwaste/shared';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Query, Schema as MongooseSchema, Types } from 'mongoose';

import {
  IMPACT_BASES,
  IMPACT_WEIGHT_SOURCES,
  type ItemImpact,
} from '../../analytics/utils/item-impact.util';
import { applySoftDeleteFilter } from '../../common/utils/soft-delete-aggregate.util';
import { pickupSlotInstant } from '../utils/pickup-time.util';

export type OrderDocument = Order & Document;

export { OrderStatus, PaymentStatus };

// Specific metadata interface for order context
interface OrderMetadata {
  source?: 'mobile' | 'web' | 'api';
  deviceInfo?: {
    userAgent?: string;
    platform?: string;
    appVersion?: string;
  };
  locationInfo?: {
    ip?: string;
    country?: string;
    city?: string;
  };
  customerPreferences?: {
    communicationPrefs?: string[];
    dietaryRestrictions?: string[];
  };
  orderTracking?: {
    estimatedPickupTime?: string;
    merchantNotes?: string[];
    statusHistory?: Array<{
      status: string;
      timestamp: Date;
      updatedBy?: string;
    }>;
  };
  paymentInfo?: {
    paymentMethod?: string;
    processingTime?: number;
    failureReason?: string;
  };
  analyticsData?: {
    sessionId?: string;
    conversionSource?: string;
    timeToOrder?: number;
  };
}

export interface OrderItem {
  offerId: Types.ObjectId;
  offerTitle: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  originalPrice: number;
  discountAmount: number;
  /**
   * The offer's first image when the order was placed; absent when it had
   * none, or for an order placed before the copy (readers fall back to the
   * live offer). Display only.
   */
  offerImage?: string;
  /**
   * The offer's estimated weight when the order was placed, '' when it had
   * none, absent for an order placed before the copy. Display, and an input
   * of the impact backfill.
   */
  estimatedWeight?: string;
  /**
   * The environmental impact inputs fixed when the order was placed
   * (`itemImpactOf`); the sustainability figures read only these. Absent on a
   * line written before the capture and not yet backfilled.
   */
  impact?: ItemImpact;
}

/** `items.impact`: every field typed explicitly, no `_id`, never defaulted as a whole. */
const ItemImpactSchema = new MongooseSchema<ItemImpact>(
  {
    methodVersion: { type: Number, required: true },
    kgPerUnit: { type: Number, required: true, min: 0 },
    weightSource: { type: String, required: true, enum: IMPACT_WEIGHT_SOURCES },
    offerType: { type: String, default: '' },
    category: { type: String, default: '' },
    multiplier: { type: Number, required: true, min: 0 },
    carbonPerKg: { type: Number, required: true, min: 0 },
    waterPerKg: { type: Number, required: true, min: 0 },
    basis: { type: String, required: true, enum: IMPACT_BASES },
  },
  { _id: false },
);

export interface PickupDetails {
  timeSlot: {
    startTime: string;
    endTime: string;
  };
  scheduledDate: Date;
  actualPickupTime?: Date;
  qrCode: string;
  pickupCode: string;
  instructions?: string;
}

export interface PaymentDetails {
  method: string;
  stripePaymentIntentId?: string;
  transactionId?: string;
  amount: number;
  currency: string;
  processingFee?: number;
}

export interface DeliveryAddress {
  street: string;
  city: string;
  postalCode: string;
  country: string;
  coordinates?: {
    type: string;
    coordinates: [number, number];
  };
}

@Schema({ timestamps: true })
export class Order {
  @Prop({ required: true })
  orderNumber!: string;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  customerId!: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'Establishment' })
  establishmentId!: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  merchantId!: Types.ObjectId;

  @Prop({
    required: true,
    type: [
      {
        offerId: { type: Types.ObjectId, ref: 'Offer', required: true },
        offerTitle: { type: String, required: true },
        quantity: { type: Number, required: true, min: 1 },
        unitPrice: { type: Number, required: true, min: 0 },
        totalPrice: { type: Number, required: true, min: 0 },
        originalPrice: { type: Number, required: true, min: 0 },
        discountAmount: { type: Number, required: true, min: 0 },
        // Copied from the offer at creation (see OrderItem); never defaulted,
        // so a missing field still means "placed before the copy".
        offerImage: { type: String },
        estimatedWeight: { type: String },
        impact: { type: ItemImpactSchema },
      },
    ],
  })
  items!: OrderItem[];

  @Prop({ type: String, enum: OrderStatus, default: OrderStatus.PENDING })
  status!: OrderStatus;

  @Prop({ type: String, enum: PaymentStatus, default: PaymentStatus.PENDING })
  paymentStatus!: PaymentStatus;

  @Prop({
    required: true,
    type: {
      timeSlot: {
        startTime: { type: String, required: true },
        endTime: { type: String, required: true },
      },
      scheduledDate: { type: Date, required: true },
      actualPickupTime: Date,
      qrCode: { type: String, required: true },
      // `length` is not a Mongoose validator: it was silently ignored. The
      // message must not echo the value - the default one does ({VALUE}), and
      // the code is what lets someone collect the order.
      pickupCode: {
        type: String,
        required: true,
        match: [PICKUP_CODE_PATTERN, 'Pickup code must be 4 or 6 digits.'],
      },
      instructions: String,
    },
  })
  pickupDetails!: PickupDetails;

  @Prop({
    required: true,
    type: {
      method: { type: String, required: true },
      stripePaymentIntentId: String,
      transactionId: String,
      amount: { type: Number, required: true, min: 0 },
      currency: { type: String, required: true, default: DEFAULT_CURRENCY },
      processingFee: { type: Number, min: 0 },
    },
  })
  paymentDetails!: PaymentDetails;

  @Prop({
    type: {
      subtotal: { type: Number, required: true, min: 0 },
      discountAmount: { type: Number, required: true, min: 0 },
      taxAmount: { type: Number, default: 0, min: 0 },
      // Renamed from `serviceFee`. It was a cash-on-delivery surcharge applied
      // in both modes — so a pickup order paid in cash was charged it, and a
      // delivery order paid online was not. The fee now depends only on
      // deliveryMode. Existing documents are renamed by
      // scripts/migrations/rename-service-fee-to-delivery-fee.ts.
      deliveryFee: { type: Number, default: 0, min: 0 },
      total: { type: Number, required: true, min: 0 },
      currency: { type: String, required: true, default: DEFAULT_CURRENCY },
      // Written at pickup confirmation by CommissionService. Deliberately NOT
      // defaulted: `undefined` is meaningful here and marks an order that
      // predates the commission-wallet model - the shared earnings
      // calculation (merchant-sales.expressions.ts) falls back to the flat
      // 81% (case LEGACY) for those. A default of 0 would silently report
      // every historical order as having earned the merchant nothing.
      merchantAmount: { type: Number, min: 0 },
      commissionSettled: { type: Number, min: 0 },
    },
  })
  pricing!: {
    subtotal: number;
    discountAmount: number;
    taxAmount: number;
    /** 0 for pickup. Included in `total`. */
    deliveryFee: number;
    total: number;
    currency: string;
    /**
     * What this order actually paid the merchant: `subtotal - commissionSettled`.
     *
     * Under the commission-wallet model the merchant is credited the **full**
     * subtotal on most orders, so this is usually equal to `subtotal` and only
     * occasionally less. Denormalised onto the order because every earnings
     * aggregation needs it and none of them can afford to join the commission
     * ledger.
     *
     * `undefined` on orders confirmed before the model existed.
     */
    merchantAmount?: number;
    /**
     * Outstanding commission collected from this order. `0` on most orders,
     * never more than half the subtotal.
     *
     * Not the commission *accrued* by this order - that is always 19% and lives
     * in the commission ledger. This is what was taken against the balance.
     */
    commissionSettled?: number;
  };

  @Prop({
    type: {
      street: String,
      city: String,
      postalCode: String,
      country: String,
      coordinates: {
        type: { type: String, enum: ['Point'], default: 'Point' },
        coordinates: { type: [Number] }, // ✅ Removed field-level index (schema-level at line 435)
      },
    },
  })
  establishmentAddress?: DeliveryAddress;

  @Prop()
  customerNotes?: string;

  @Prop()
  merchantNotes?: string;

  @Prop()
  cancellationReason?: string;

  /**
   * Why the platform cancelled it, next to the human text above. Set by the
   * store-stop path only (`ORDER_CANCELLATION_CODES`); unset on every other
   * cancellation and on orders cancelled before it existed.
   */
  @Prop({ type: String, enum: ORDER_CANCELLATION_CODES })
  cancellationCode?: OrderCancellationCode;

  /**
   * When the customer (and the driver it unassigned) of an order a store stop
   * cancelled were told (`StoreStopService`): set once every channel's job is
   * queued. Internal, as are the two fields below: no response exposes them.
   */
  @Prop({ type: Date })
  storeStopNoticeAt?: Date;

  /**
   * A store stop cancelled this order and nobody has been told yet. Written
   * by the cancellation claim itself (with `cancellationCode`), so the notice
   * is owed even when the run that cancelled it crashed, and whatever then
   * becomes of the store's stop; unset once told. The sweep reads it across
   * stores through the `store_stop_notice_pending` index.
   */
  @Prop({ type: Boolean })
  storeStopNoticePending?: boolean;

  /**
   * The lease of the run telling this order's notice: claimed
   * compare-and-set when absent or older than `STORE_STOP_NOTICE_LEASE_MS`,
   * given back when a channel cannot be queued. A run that crashed holding
   * it leaves it to expire, and the next run claims it again.
   */
  @Prop({ type: Date })
  storeStopNoticeClaimedAt?: Date;

  @Prop()
  refundReason?: string;

  @Prop({ type: Date })
  reservedAt?: Date;

  @Prop({ type: Date })
  confirmedAt?: Date;

  @Prop({ type: Date })
  readyAt?: Date;

  @Prop({ type: Date })
  pickedUpAt?: Date;

  @Prop({ type: Date })
  cancelledAt?: Date;

  @Prop({ type: Date })
  expiredAt?: Date;

  @Prop({ type: Date })
  expiresAt?: Date;

  @Prop({ default: false })
  isRated!: boolean;

  @Prop({ type: Types.ObjectId, ref: 'Review' })
  reviewId?: Types.ObjectId;

  @Prop({ type: [String], default: [] })
  notificationsSent!: string[];

  @Prop({ type: Object })
  metadata?: OrderMetadata;
  @Prop({ type: Date })
  createdAt?: Date;

  @Prop({ type: Date })
  updatedAt?: Date;
  @Prop({ default: false })
  isDeleted!: boolean;
  @Prop()
  deletedAt?: Date;
  @Prop({ type: Boolean, default: false })
  merchantApprovedExpiration!: boolean;
  @Prop()
  deletedBy?: string;
  @Prop({
    type: {
      newDate: Date,
      requestedAt: Date,
      approved: { type: Boolean, default: null },
    },
    default: null,
  })
  pickupExtensionRequest!: {
    newDate: Date;
    requestedAt: Date;
    approved: boolean | null;
  };

  // =============================================================================
  // ONLINE PAYMENT FIELDS — Konnect Consumer Payment
  // =============================================================================

  @Prop({ type: String, enum: ['konnect', 'smt', 'cash'] })
  paymentProvider?: string;

  @Prop({
    type: {
      _id: false,
      provider: String,
      reference: String,
      payUrl: String,
      expiresAt: Date,
    },
  })
  paymentSession?: {
    provider: string;
    reference: string;
    payUrl: string;
    expiresAt: Date;
  };

  @Prop({ type: Date })
  paymentExpiresAt?: Date;

  /**
   * Last time PaymentExpiryTask could not settle this unpaid order (Konnect
   * unreachable, or a completed payment not confirmed). Orders the task keeps
   * failing on go to the back of its queue, and the first stamp after
   * `expiresAt` raises the one alert for the order.
   */
  @Prop({ type: Date, default: null })
  paymentCheckedAt?: Date | null;

  @Prop({ type: Number, default: 0 })
  paymentAttemptSequence?: number;

  /**
   * When the online payment succeeded: written in the same atomic update that
   * flips the order to PAID (KonnectOrderService.handleOrderWebhook). It starts
   * the consumer's 30-minute cancel window (`canCancelPaidOrder` in
   * @foodwaste/shared). No default and no backfill on purpose: an order paid
   * before this field existed has no window, which is the safe side.
   */
  @Prop({ type: Date })
  paidAt?: Date;

  /**
   * The client's Idempotency-Key for the POST that created this order, so a
   * retry of that POST returns this order instead of creating another
   * (orders/utils/order-idempotency.util.ts). Absent on orders from clients
   * that send none. Not returned by default reads.
   */
  @Prop({ type: String, select: false })
  idempotencyKey?: string;

  /** Hash of the request that used `idempotencyKey`; a reuse with another body is refused. */
  @Prop({ type: String, select: false })
  requestFingerprint?: string;

  @Prop({ type: Date })
  completedAt?: Date;

  @Prop({ type: Date })
  pendingPaymentAt?: Date;

  // Donation tracking - 1% of order goes to community food relief
  @Prop({ default: 0, min: 0 })
  donationAmount!: number;

  @Prop({ type: Types.ObjectId, ref: 'DonationPool' })
  donationPoolId?: Types.ObjectId;

  // =============================================================================
  // PICKUP SECURITY - Brute-force protection
  // =============================================================================

  /**
   * Tracks failed pickup code attempts for security lockout
   * After 5 failed attempts, order is locked for pickup validation
   */
  @Prop({ default: 0, min: 0 })
  failedPickupAttempts!: number;

  @Prop()
  lastFailedPickupAt?: Date;

  /**
   * When true, pickup validation is locked due to too many failed attempts
   * Merchant must manually unlock or customer contacts support
   */
  @Prop({ default: false })
  pickupLocked!: boolean;

  @Prop()
  pickupLockedAt?: Date;

  @Prop()
  pickupLockedReason?: string;

  // =============================================================================
  // DELIVERY FIELDS — Driver Role MVP (Task 4)
  // =============================================================================

  // Delivery mode — customer selects at order creation
  @Prop({ type: String, enum: ['pickup', 'delivery'], default: 'pickup' })
  deliveryMode!: 'pickup' | 'delivery';

  // Customer delivery address — written once at order creation, never updated
  @Prop({
    type: {
      _id: false,
      city: String,
      coordinates: { _id: false, lat: Number, lng: Number },
    },
  })
  deliveryAddress?: {
    city: string;
    coordinates: { lat: number; lng: number };
  };

  // Pre-computed pickup window boundaries — indexed for driver pool query
  @Prop({ type: Date })
  collectionStartTime?: Date;

  @Prop({ type: Date })
  collectionEndTime?: Date;

  // Driver assignment
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  driverId?: Types.ObjectId | null;

  // Delivery lifecycle timestamps — set by DriversService on each transition.
  // findOneAndUpdate bypasses pre-save hooks, so these are written explicitly.
  @Prop({ type: Date })
  driverAssignedAt?: Date;

  /**
   * When the 2-hour pickup reminder was claimed for sending. Its presence is
   * the at-most-once guard shared by the queue job and the sweep
   * (orders/services/pickup-reminder.service.ts). Absent until then; no
   * default on purpose: the sweep selects `{ $exists: false }`.
   */
  @Prop({ type: Date })
  pickupReminderSentAt?: Date;

  @Prop({ type: Date })
  driverPickedUpAt?: Date;

  @Prop({ type: Date })
  deliveredAt?: Date;

  // Financials — all computed at order creation, immutable
  @Prop({ type: Number, min: 0 })
  estimatedDistanceKm?: number;

  @Prop({ type: Number, min: 0 })
  deliveryFee?: number;

  @Prop({ type: Number, min: 0 })
  driverEarnings?: number;

  @Prop({ type: Number, min: 0 })
  platformDeliveryCommission?: number;

  // Driver reliability — incremented on each unassign
  @Prop({ type: Number, default: 0, min: 0 })
  driverCancellationCount!: number;

  // Audit trail of every unassignment — who dropped the order, why, and when.
  // `auto` distinguishes a delivery-timeout release from a manual driver action.
  @Prop({
    type: [
      {
        _id: false,
        driverId: { type: Types.ObjectId, ref: 'User' },
        reason: String,
        auto: Boolean,
        at: Date,
      },
    ],
    default: [],
  })
  driverUnassignments!: Array<{
    driverId: Types.ObjectId;
    reason?: string;
    auto: boolean;
    at: Date;
  }>;

  // ===========================================================================
  // COMMISSION-SETTLEMENT MODEL - see .claude/work/commission-settlement-model.md
  // ===========================================================================

  /**
   * Who holds the customer's payment. Written once at creation from the
   * payment method (`resolvePaymentControl`) and never re-derived, so a later
   * change to that table cannot re-classify an existing order.
   *
   * No default: an order without it predates the field, and a default would
   * assert a collector nobody recorded. `scripts/migrations/backfill-payment-control.ts`
   * fills historical orders once, from their stored payment method.
   */
  @Prop({
    type: {
      _id: false,
      controlledBy: { type: String, enum: ['TFTW', 'MERCHANT'], required: true },
      collector: {
        type: String,
        enum: ['MERCHANT', 'DRIVER', 'PAYMENT_GATEWAY'],
        required: true,
      },
    },
  })
  paymentControl?: {
    controlledBy: 'TFTW' | 'MERCHANT';
    collector: 'MERCHANT' | 'DRIVER' | 'PAYMENT_GATEWAY';
  };

  /**
   * The order's commission decision, frozen when it was made - at pickup
   * confirmation, or at the driver's pickup from the merchant for delivery.
   * Written in the same transaction as the ledger row and never edited;
   * refunds add REVERSAL rows instead.
   *
   * `model: 'LEGACY'` marks a decision made by the pre-cutoff engine (online
   * pickups only, which accrued and settled on the same order).
   */
  @Prop({
    type: {
      _id: false,
      model: { type: String, enum: ['LEGACY', 'V2'], required: true },
      kind: { type: String, enum: ['NORMAL', 'SETTLEMENT'], required: true },
      controlledBy: { type: String, enum: ['TFTW', 'MERCHANT'] },
      accrued: { type: Number, required: true, min: 0 },
      settled: { type: Number, required: true, min: 0 },
      merchantAmount: { type: Number, required: true, min: 0 },
      dueBefore: { type: Number, required: true },
      dueAfter: { type: Number, required: true },
      // The store's collection round; absent on decisions made before rounds.
      collectingBefore: { type: Number, min: 0 },
      collectingAfter: { type: Number, min: 0 },
      appliedAt: { type: Date, required: true },
    },
  })
  commission?: {
    model: 'LEGACY' | 'V2';
    kind: 'NORMAL' | 'SETTLEMENT';
    controlledBy?: 'TFTW' | 'MERCHANT';
    accrued: number;
    settled: number;
    merchantAmount: number;
    dueBefore: number;
    dueAfter: number;
    collectingBefore?: number;
    collectingAfter?: number;
    appliedAt: Date;
  };

  /**
   * What the driver must do with money on this delivery, frozen at the
   * driver's pickup from the merchant. The driver app shows these figures; it
   * never computes them, and they are never recalculated on re-open.
   */
  @Prop({
    type: {
      _id: false,
      payMerchant: { type: Number, required: true, min: 0 },
      collectFromCustomer: { type: Number, required: true, min: 0 },
      driverKeeps: { type: Number, required: true, min: 0 },
      frozenAt: { type: Date, required: true },
    },
  })
  driverInstruction?: {
    payMerchant: number;
    collectFromCustomer: number;
    driverKeeps: number;
    frozenAt: Date;
  };

  /**
   * What the driver holding this delivery pays the store at pickup, locked
   * when he accepted it (`CommissionService.lockStorePay`), and the part of the
   * order that goes to the store's settlement instead. Pickup settles exactly
   * `settlement`, so `driverInstruction.payMerchant` equals `payStore`.
   *
   * While the order is DRIVER_ASSIGNED its `settlement` is held from the
   * store's round: the next driver is quoted what is left. Leaving that status
   * (pickup, unassign, timeout, any cancel) stops it counting; a release also
   * removes it. Absent on orders accepted before locks existed.
   * Spec: `.claude/work/driver-pay-locked-at-accept.md`.
   */
  @Prop({
    type: {
      _id: false,
      payStore: { type: Number, required: true, min: 0 },
      settlement: { type: Number, required: true, min: 0 },
      lockedAt: { type: Date, required: true },
    },
    default: undefined,
  })
  storePayLock?: {
    payStore: number;
    settlement: number;
    lockedAt: Date;
  };

  /**
   * Why a delivery failed after the driver collected the food, and what
   * happened to the food. Required whenever a delivery fails - see
   * `DriverCashService.failDelivery`.
   */
  @Prop({
    type: {
      _id: false,
      reason: {
        type: String,
        enum: [
          'CUSTOMER_REFUSED',
          'CUSTOMER_UNREACHABLE',
          'CUSTOMER_UNAVAILABLE',
          'MERCHANT_FAULT',
          'DRIVER_FAULT',
        ],
        required: true,
      },
      faultParty: { type: String, enum: ['CUSTOMER', 'MERCHANT', 'DRIVER'], required: true },
      recovery: {
        type: String,
        enum: ['RECOVERABLE_PENDING', 'RETURNED_TO_MERCHANT', 'UNRECOVERABLE'],
        required: true,
      },
      notes: { type: String, maxlength: 500 },
      recordedAt: { type: Date, required: true },
      recordedBy: { type: Types.ObjectId, ref: 'User', required: true },
    },
  })
  deliveryFailure?: {
    reason:
      | 'CUSTOMER_REFUSED'
      | 'CUSTOMER_UNREACHABLE'
      | 'CUSTOMER_UNAVAILABLE'
      | 'MERCHANT_FAULT'
      | 'DRIVER_FAULT';
    faultParty: 'CUSTOMER' | 'MERCHANT' | 'DRIVER';
    recovery: 'RECOVERABLE_PENDING' | 'RETURNED_TO_MERCHANT' | 'UNRECOVERABLE';
    notes?: string;
    recordedAt: Date;
    recordedBy: Types.ObjectId;
  };
}

export const OrderSchema = SchemaFactory.createForClass(Order);

// =============================================================================
// PERFORMANCE INDEXES - Base Coverage
// =============================================================================

/**
 * Customer Order History Index
 * - Primary index for customer order retrieval
 * - Sorted by creation date (newest first)
 * - Query pattern: find({ customerId }).sort({ createdAt: -1 })
 */
OrderSchema.index({ customerId: 1, createdAt: -1 });

// merchantId_1_status_1 removed — prefix-covered by merchantId_1_status_1_createdAt_-1
// establishmentId_1_status_1 removed — prefix-covered by establishmentId_1_status_1_createdAt_-1

/**
 * Establishment Last-Order Lookup Index
 * - Optimises admin $lookup: { establishmentId } + sort { createdAt: -1 } + limit 1
 * - Without this MongoDB does a full collection scan per establishment row
 */
OrderSchema.index({ establishmentId: 1, createdAt: -1 });

/**
 * Order Expiration Management Index
 * - Critical for automated expiration cron jobs
 * - Query pattern: find({ status: 'confirmed', expiresAt: { $lt: now } })
 */
OrderSchema.index({ status: 1, expiresAt: 1 });

/**
 * Order Number Lookup Index
 * - Unique identifier for order retrieval
 * - Query pattern: findOne({ orderNumber: 'ORD-123456' })
 */
OrderSchema.index({ orderNumber: 1 }, { unique: true });

/**
 * Idempotent order creation
 * - One order per (customer, Idempotency-Key): a retried POST /orders finds
 *   the first order, and two concurrent retries cannot both insert
 * - Partial, so the many orders created without a key are not indexed
 * - Query pattern: findOne({ customerId, idempotencyKey })
 */
OrderSchema.index(
  { customerId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
    name: 'uniq_customer_idempotency_key',
  },
);

/**
 * QR Code Verification Index
 * - Unique index for pickup verification
 * - Query pattern: findOne({ 'pickupDetails.qrCode': scannedCode })
 */
OrderSchema.index({ 'pickupDetails.qrCode': 1 }, { unique: true });

/**
 * Pickup Code Lookup Index
 * - Manual verification fallback
 * - Query pattern: findOne({ 'pickupDetails.pickupCode': '123456' })
 */
OrderSchema.index({ 'pickupDetails.pickupCode': 1 });

/**
 * Stripe Payment Intent Index
 * - Enables payment webhook reconciliation
 * - Query pattern: findOne({ 'paymentDetails.stripePaymentIntentId': intent_id })
 */
OrderSchema.index({ 'paymentDetails.stripePaymentId': 1 });

// =============================================================================
// ENTERPRISE-GRADE OPTIMIZATION INDEXES
// =============================================================================
// Added per production readiness audit recommendations

/**
 * Triple Compound Index - Customer Filtered History
 * - Optimizes customer order history with status filtering
 * - Supports pagination and filtering simultaneously
 * - Query pattern: find({ customerId, status: 'picked_up' }).sort({ createdAt: -1 })
 * - Use case: "Show me all my completed orders"
 */
OrderSchema.index({ customerId: 1, status: 1, createdAt: -1 });

/**
 * Payment Processing Index
 * - Optimizes payment status queries for reconciliation
 * - Critical for financial reporting and failed payment recovery
 * - Query pattern: find({ paymentStatus: 'failed', createdAt: { $gte: yesterday } })
 */
OrderSchema.index({ paymentStatus: 1, createdAt: -1 });

/**
 * Payment Method Analytics Index
 * - Enables payment method usage analysis
 * - Query pattern: aggregate by payment method type
 */
OrderSchema.index({ 'paymentDetails.method': 1, createdAt: -1 });

/**
 * Soft Delete Recovery Index
 * - Optimizes queries for deleted orders (data retention compliance)
 * - Sparse index (only deleted orders)
 * - Query pattern: find({ isDeleted: true, deletedAt: { $gte: startDate } })
 */
OrderSchema.index({ isDeleted: 1, deletedAt: 1 }, { sparse: true });

/**
 * Merchant Revenue Analytics Index
 * - Optimizes revenue queries per merchant
 * - Query pattern: find({ merchantId, status: 'picked_up' }).aggregate(pricing.total)
 */
OrderSchema.index({ merchantId: 1, status: 1, createdAt: -1 });

/**
 * Pickup Date Range Index
 * - Optimizes queries for orders within specific pickup windows
 * - Query pattern: find({ 'pickupDetails.scheduledDate': { $gte: today, $lt: tomorrow } })
 */
OrderSchema.index({ 'pickupDetails.scheduledDate': 1, status: 1 });

/**
 * Review Tracking Index
 * - Finds orders without reviews for reminder campaigns
 * - Query pattern: find({ isRated: false, status: 'picked_up', pickedUpAt: { $lt: twoDaysAgo } })
 */
OrderSchema.index({ isRated: 1, status: 1, pickedUpAt: 1 });

/**
 * Owed loyalty points sweep (`OwedOrderPointsService`): completed orders by
 * completion time, a pickup (PICKED_UP / COMPLETED) at `pickedUpAt`, a
 * delivery (DELIVERED) at `deliveredAt`.
 * - Query pattern: find({ status: { $in: [...] }, pickedUpAt: { $gt, $lte } }).sort({ pickedUpAt: 1 })
 */
OrderSchema.index({ status: 1, pickedUpAt: 1 });
OrderSchema.index({ status: 1, deliveredAt: 1 });

/**
 * Establishment Filtered History Index
 * - Completes the triple compound for establishment-scoped dashboard queries
 * - Supports pagination, status filtering, and date sorting simultaneously
 * - Query pattern: find({ establishmentId, status }).sort({ createdAt: -1 })
 */
OrderSchema.index({ establishmentId: 1, status: 1, createdAt: -1 });

/**
 * Donation Tracking Index
 * - Optimizes donation pool reconciliation
 * - Query pattern: find({ donationPoolId, createdAt: { $gte: monthStart } })
 */
OrderSchema.index({ donationPoolId: 1, createdAt: -1 }, { sparse: true });

/**
 * Extension Request Management Index
 * - Tracks pickup extension requests needing approval
 * - Query pattern: find({ 'pickupExtensionRequest.approved': null })
 */
OrderSchema.index({ 'pickupExtensionRequest.approved': 1 }, { sparse: true });

// =============================================================================
// DELIVERY INDEXES — Driver Role MVP (Task 4)
// =============================================================================

/**
 * 2dsphere index for $near queries against establishment location.
 * Standalone — cannot be combined into a compound index (MongoDB limitation for $near).
 *
 * No `sparse: true`. A 2dsphere index is always sparse and MongoDB ignores the
 * option, so setting it changed nothing about behaviour — but it made the spec
 * differ from the index already in the database, and MongoDB refuses to reconcile
 * a same-name same-key index whose options differ ("An existing index has the same
 * name as the requested index"). That blocked index creation for the whole orders
 * collection.
 * Ref: https://www.mongodb.com/docs/manual/core/index-sparse/
 */
OrderSchema.index({ 'establishmentAddress.coordinates': '2dsphere' });

/**
 * Compound index covering all driver-pool filter fields.
 * Supports: find({ deliveryMode, status, driverId, collectionEndTime, collectionStartTime })
 */
OrderSchema.index({
  deliveryMode: 1,
  status: 1,
  driverId: 1,
  collectionEndTime: 1,
  collectionStartTime: 1,
});

/**
 * Driver own active/history order queries.
 * Supports: find({ driverId }).sort({ createdAt: -1 }) with optional status filter
 */
OrderSchema.index({ driverId: 1, status: 1, createdAt: -1 });

/**
 * Driver reliability lookups on the admin fleet dashboard.
 * Multikey index over the unassignment trail.
 * Supports: find({ 'driverUnassignments.driverId': { $in: [...] } }) — used by
 * both the per-driver release count and the unassignment trail panel. Without
 * it those two are collection scans of every order ever placed.
 */
OrderSchema.index({ 'driverUnassignments.driverId': 1 });

/**
 * Payment Expiry Cron Index
 * - Query pattern: find({ status: 'pending_payment', paymentExpiresAt: { $lte: now } })
 */
OrderSchema.index({ status: 1, paymentExpiresAt: 1 });

/**
 * Store-stop notices still owed, across stores, oldest first
 * (`OrdersService.findPendingStoreStopNotices`, the store-stop sweep).
 * Partial: only the few orders whose notice is owed are in it, never the
 * whole collection. Partial, not sparse (MongoDB refuses both on one index).
 */
OrderSchema.index(
  { storeStopNoticePending: 1, _id: 1 },
  { name: 'store_stop_notice_pending', partialFilterExpression: { storeStopNoticePending: true } },
);

// Virtual for checking if order is expired
OrderSchema.virtual('isExpired').get(function () {
  return this.expiresAt && new Date() > this.expiresAt;
});

OrderSchema.virtual('totalItems').get(function () {
  return this.items.reduce((sum, item) => sum + item.quantity, 0);
});

// Pre-save middleware to auto-expire orders
OrderSchema.pre('save', function (next) {
  // Fallback: if expiresAt was NOT set by the service layer (e.g. legacy
  // code-path), compute it from the pickup end time + 30 minutes.
  // The primary calculation happens in OrdersService.create() using
  // offer.availableUntil + GRACE_PERIOD_MS.
  if (
    this.isModified('status') &&
    (this.status === OrderStatus.RESERVED || this.status === OrderStatus.CONFIRMED) &&
    !this.expiresAt
  ) {
    const pickupDate = pickupSlotInstant(
      this.pickupDetails.scheduledDate,
      this.pickupDetails.timeSlot.endTime,
    );
    this.expiresAt = new Date(pickupDate.getTime() + 30 * 60 * 1000); // +30 minutes fallback
  }

  if (this.isModified('status')) {
    const now = new Date();
    switch (this.status) {
      case OrderStatus.RESERVED:
        this.reservedAt = now;
        break;
      case OrderStatus.CONFIRMED:
        this.confirmedAt = now;
        break;
      case OrderStatus.READY_FOR_PICKUP:
        this.readyAt = now;
        break;
      case OrderStatus.PICKED_UP:
        this.pickedUpAt = now;
        break;
      case OrderStatus.DRIVER_ASSIGNED:
        this.driverAssignedAt = now;
        break;
      case OrderStatus.OUT_FOR_DELIVERY:
        this.driverPickedUpAt = now;
        break;
      case OrderStatus.DELIVERED:
        this.deliveredAt = now;
        break;
      case OrderStatus.CANCELLED:
        this.cancelledAt = now;
        break;
      case OrderStatus.EXPIRED:
        this.expiredAt = now;
        break;
      case OrderStatus.PENDING_PAYMENT:
        this.pendingPaymentAt = now;
        break;
      case OrderStatus.COMPLETED:
        this.completedAt = now;
        break;
      case OrderStatus.PENDING:
      case OrderStatus.REFUNDED:
        break;
    }
  }

  next();
});

// =============================================================================
// SOFT-DELETE MIDDLEWARE — Auto-exclude deleted orders from queries
// Bypass with: .setOptions({ includeDeleted: true })
// =============================================================================

OrderSchema.pre<Query<OrderDocument[], OrderDocument>>(/^find/, function (next) {
  const queryOptions = this.getOptions() as Record<string, unknown> | undefined;
  if (queryOptions?.['includeDeleted'] !== true) {
    this.where({ isDeleted: { $ne: true } });
  }
  next();
});

OrderSchema.pre('aggregate', function () {
  const options = (this as { options?: Record<string, unknown> }).options;
  if (options?.['includeDeleted'] !== true) {
    applySoftDeleteFilter(this);
  }
});

/**
 * Expiration sweep index — range-first on purpose.
 *
 * `order.service.ts` expires orders with
 * `find({ expiresAt: { $lte: now }, status: { $nin: [...] } })`. `$nin` is a
 * negation, so it gives no equality bound the index can seek on; the only
 * selective bound is the range on `expiresAt`, which therefore leads. This is
 * the deliberate exception to ESR — the sibling `{ status, expiresAt }` above
 * serves the equality-on-status queries.
 *
 * The explicit name matches the index already present in production. A given
 * key pattern cannot exist under two names, so renaming it here would make
 * creation fail with IndexOptionsConflict.
 */
OrderSchema.index({ expiresAt: 1, status: 1 }, { name: 'idx_orders_expiresAt_status' });
