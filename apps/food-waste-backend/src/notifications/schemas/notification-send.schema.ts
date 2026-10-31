import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

import { APP_LOCALES, type AppLocale } from '../../common/i18n/request-locale';
import {
  SEND_DEVICE_PLATFORMS,
  SEND_REASONS,
  SEND_STATUSES,
  type SendDevicePlatform,
  type SendDeviceRecord,
  type SendReason,
  type SendStatus,
} from '../engine/ledger/send-ledger';
import {
  OPT_OUT_KINDS,
  type OptOutKind,
  PURCHASE_KINDS,
  type PurchaseKind,
} from '../outcomes/outcome-events';
import { DEVICE_RESULT_KINDS, type DeviceResultKind } from '../utils/push-device-result.util';

export type NotificationSendDocument = NotificationSend & Document;

/** Not exported: the schema registry reads every exported `*Schema` as a model. */
@Schema({ _id: false })
class SendDevice implements SendDeviceRecord {
  /** sha256 of the token; the token itself is never stored. */
  @Prop({ type: String, required: true })
  tokenHash!: string;

  @Prop({ type: String, enum: [...DEVICE_RESULT_KINDS], required: true })
  result!: DeviceResultKind;

  /** From the preference document's device state at dispatch, by token hash. */
  @Prop({ type: String, enum: [...SEND_DEVICE_PLATFORMS], required: true })
  platform!: SendDevicePlatform;

  @Prop({ type: String })
  fcmMessageId?: string;

  @Prop({ type: String })
  errorCode?: string;

  @Prop({ type: String })
  errorMessage?: string;

  @Prop({ type: Number, required: true })
  attempt!: number;
}

const SendDeviceSchema = SchemaFactory.createForClass(SendDevice);

/**
 * One planned promotional push and what became of it
 * (`engine/ledger/send-ledger.ts`). Written only by `NotificationEngine`.
 * Erased with the account (`AdminUserEventsListener`), and after 90 days.
 */
@Schema({ timestamps: true, collection: 'notification_sends' })
export class NotificationSend {
  @Prop({ type: String, required: true })
  type!: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Offer', required: true })
  offerId!: Types.ObjectId;

  /** `<type>:<userId>:<offerId>:<Tunis day>`, unique while `holdsKey`. */
  @Prop({ type: String, required: true })
  sendKey!: string;

  @Prop({ type: Boolean, required: true })
  holdsKey!: boolean;

  @Prop({ type: String, enum: [...SEND_STATUSES], required: true })
  status!: SendStatus;

  /** When it was planned to go. */
  @Prop({ type: Date, required: true })
  dueAt!: Date;

  /** When it is next due, or when the worker holding it loses its lease. Absent once terminal. */
  @Prop({ type: Date })
  nextAttemptAt?: Date;

  /** The claim holding it while `processing` or `dispatching`. */
  @Prop({ type: String })
  leaseOwner?: string;

  /** Claims so far. */
  @Prop({ type: Number, default: 0 })
  attempt!: number;

  /** Dispatches so far (at most MAX_DISPATCHES). */
  @Prop({ type: Number, default: 0 })
  dispatchCount!: number;

  @Prop({ type: Date })
  dispatchedAt?: Date;

  @Prop({ type: Date })
  sentAt?: Date;

  /** Set when quiet hours held it, kept after: `held` counts once, by how it ended. */
  @Prop({ type: Date })
  heldUntil?: Date;

  @Prop({ type: String, enum: [...SEND_REASONS] })
  reason?: SendReason;

  /** The settings version whose wording was used (the later A/B PR and the outcome stats read it). */
  @Prop({ type: Number })
  copyVersion?: number;

  @Prop({ type: String, enum: ['admin', 'default'] })
  copySource?: 'admin' | 'default';

  @Prop({ type: String, enum: [...APP_LOCALES] })
  locale?: AppLocale;

  /**
   * The Tunis day this send held a promotional cap place in: written with the
   * move to `dispatching`, after the place was taken for that day, and dropped
   * when a `skipped` or `failed` end gives the place back. A `cap_reached` row
   * never has one. The place itself is the send's id in that person's
   * `promotionalSends`; a crash between the take and the move leaves a place
   * with no `capDay` yet, which the row's next claim settles.
   */
  @Prop({ type: String })
  capDay?: string;

  /** On a retry, the only devices to send to: those whose last answer was "not now". */
  @Prop({ type: [String], default: undefined })
  retryTokenHashes?: string[];

  /** Set, with the device record, when a device's answer may have shown it (`mayHaveShownBy`): it then never ends `skipped` or `failed`. */
  @Prop({ type: Boolean, default: false })
  mayHaveShown!: boolean;

  @Prop({ type: [SendDeviceSchema], default: [] })
  devices!: SendDeviceRecord[];

  @Prop({ type: Types.ObjectId })
  episodeId?: Types.ObjectId;

  @Prop({ type: Number })
  wave?: number;

  // What happened after a `sent` push (plan 1C, `notifications/outcomes`).
  // Each is written once (`OutcomeRecorder`): a replayed event or a second
  // tap changes nothing.

  /** The first tap that opened it (`POST /notifications/sends/:sendId/open`). */
  @Prop({ type: Date })
  openedAt?: Date;

  /**
   * When the order attributed to this push was placed: an order of this
   * offer within PURCHASE_WINDOW_MS of `sentAt` (owner ruling R2), paid or not.
   */
  @Prop({ type: Date })
  attributedAt?: Date;

  /** `after_open` when it was opened at or before the order, else `without_open`. */
  @Prop({ type: String, enum: [...PURCHASE_KINDS] })
  attributionKind?: PurchaseKind;

  /** The attributed order: at most one per push, and one push per order. */
  @Prop({ type: Types.ObjectId, ref: 'Order' })
  orderId?: Types.ObjectId;

  /** When the attributed order was completed and paid: a successful purchase (owner ruling R2). */
  @Prop({ type: Date })
  purchasedAt?: Date;

  /** The attribution's kind, copied when the purchase succeeded. */
  @Prop({ type: String, enum: [...PURCHASE_KINDS] })
  purchaseKind?: PurchaseKind;

  /** The successful purchase was refunded afterwards: taken back once, never erased. */
  @Prop({ type: Date })
  purchaseReversedAt?: Date;

  /** The person turned these pushes off within OUTCOME_WINDOW_MS of `sentAt`. */
  @Prop({ type: Date })
  optOutAt?: Date;

  @Prop({ type: String, enum: [...OPT_OUT_KINDS] })
  optOutKind?: OptOutKind;

  /** A device of theirs reported the OS permission going from granted to denied. */
  @Prop({ type: Date })
  osPermissionRevokedAt?: Date;

  /** They removed this offer from their favourites: never an opt-out. */
  @Prop({ type: Date })
  favoriteRemovedAt?: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const NotificationSendSchema = SchemaFactory.createForClass(NotificationSend);

/** One message per person, offer and Tunis day; skipped and failed rows give it back. */
NotificationSendSchema.index(
  { sendKey: 1 },
  { unique: true, partialFilterExpression: { holdsKey: true }, name: 'send_key_held' },
);
/** The sweep's pages: every row with a deadline, by deadline then id (its page cursor). */
NotificationSendSchema.index(
  { nextAttemptAt: 1, _id: 1 },
  { partialFilterExpression: { nextAttemptAt: { $exists: true } }, name: 'send_due' },
);
/** Attribution (plan 1C) and the erasure, by person. */
NotificationSendSchema.index({ userId: 1, offerId: 1, createdAt: -1 }, { name: 'send_user_offer' });
NotificationSendSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 90 * 86_400, name: 'send_ttl' },
);
/**
 * An order's push (owner ruling R2): the completion and the refund find the
 * row by its order, and unique makes "one push per order" hold even for two
 * attributions of the same order at once. Partial: only attributed rows.
 */
NotificationSendSchema.index(
  { orderId: 1 },
  {
    unique: true,
    partialFilterExpression: { orderId: { $exists: true } },
    name: 'send_order',
  },
);
/**
 * "Last told" for a wave's order (plan 1C): a person's latest favourite-back
 * `sentAt`, read for a wave's candidates at once. Partial: only sent rows
 * have one.
 */
NotificationSendSchema.index(
  { userId: 1, type: 1, sentAt: -1 },
  { partialFilterExpression: { sentAt: { $exists: true } }, name: 'send_user_sent' },
);
