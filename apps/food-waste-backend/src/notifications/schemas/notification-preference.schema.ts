import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

import {
  CONSENT_CLIENT_SOURCES,
  CONSENT_DECISIONS,
  type ConsentClientSource,
  type ConsentDecision,
  PUSH_CONSENT_SOURCES,
  PUSH_CONSENT_STATUSES,
  type PushConsentSource,
  type PushConsentStatus,
} from '../consent/favorite-back-consent';
import { NotificationChannel } from '../types/notification.types';
import {
  DEVICE_OS_PERMISSIONS,
  type DeviceOsPermission,
  OFFERS_CHANNEL_STATES,
  type OffersChannelState,
} from '../utils/push-device-result.util';

export type NotificationPreferenceDocument = NotificationPreference & Document;

@Schema({ _id: false })
export class FavoriteBackConsentRecord {
  @Prop({ type: String, enum: PUSH_CONSENT_STATUSES, required: true })
  status!: PushConsentStatus;

  @Prop({ type: String, enum: PUSH_CONSENT_SOURCES })
  source?: PushConsentSource;

  @Prop({ type: String })
  textVersion?: string;

  @Prop({ type: Date })
  updatedAt?: Date;

  @Prop({ type: Date })
  snoozedUntil?: Date;
}
const FavoriteBackConsentRecordSchema = SchemaFactory.createForClass(FavoriteBackConsentRecord);

@Schema({ _id: false })
export class NotificationConsents {
  @Prop({ type: FavoriteBackConsentRecordSchema })
  favoriteBack?: FavoriteBackConsentRecord;
}
const NotificationConsentsSchema = SchemaFactory.createForClass(NotificationConsents);

@Schema({ _id: false })
export class ConsentHistoryEntry {
  @Prop({ type: String, enum: ['favoriteBack'], required: true })
  consent!: 'favoriteBack';

  @Prop({ type: String, enum: CONSENT_DECISIONS, required: true })
  decision!: ConsentDecision;

  @Prop({ type: String, enum: CONSENT_CLIENT_SOURCES, required: true })
  source!: ConsentClientSource;

  @Prop({ type: String, required: true })
  textVersion!: string;

  @Prop({ type: Date, required: true })
  at!: Date;
}
const ConsentHistoryEntrySchema = SchemaFactory.createForClass(ConsentHistoryEntry);

@Schema({ _id: false })
export class DeviceStateEntry {
  @Prop({ type: String, required: true })
  tokenHash!: string;

  @Prop({ type: String, enum: DEVICE_OS_PERMISSIONS, required: true })
  osPermission!: DeviceOsPermission;

  @Prop({ type: String })
  platform?: string;

  /** Android only: the Offers channel as the app last reported it; missing when it never did. */
  @Prop({ type: String, enum: OFFERS_CHANNEL_STATES })
  offersChannel?: OffersChannelState;

  /** When the server took that report (server time, never the phone's clock). */
  @Prop({ type: Date })
  offersChannelCheckedAt?: Date;

  @Prop({ type: Date, required: true })
  updatedAt!: Date;
}
const DeviceStateEntrySchema = SchemaFactory.createForClass(DeviceStateEntry);

@Schema({
  timestamps: true,
  collection: 'notification_preferences',
})
export class NotificationPreference {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, unique: true })
  userId!: Types.ObjectId;

  @Prop({
    type: Map,
    of: {
      push: { type: Boolean, default: true },
      email: { type: Boolean, default: true },
      sms: { type: Boolean, default: false },
    },
    default: () => ({
      [NotificationChannel.ORDER_UPDATES]: { push: true, email: true, sms: false },
      [NotificationChannel.PICKUP_REMINDERS]: { push: true, email: true, sms: true },
      [NotificationChannel.OFFERS]: { push: true, email: false, sms: false },
      [NotificationChannel.MARKETING]: { push: false, email: true, sms: false },
      [NotificationChannel.SECURITY]: { push: true, email: true, sms: true },
      [NotificationChannel.ADMIN]: { push: true, email: true, sms: false },
    }),
  })
  channels!: Map<
    NotificationChannel,
    {
      push: boolean;
      email: boolean;
      sms: boolean;
    }
  >;

  @Prop({ default: false })
  globalPushEnabled!: boolean;

  @Prop({ default: true })
  globalEmailEnabled!: boolean;

  @Prop({ default: false })
  globalSmsEnabled!: boolean;

  /**
   * The person's own three channel switches, saved when an admin deletion
   * turns them all off, so a restore puts back exactly what they had chosen
   * instead of guessing. Present only between a deletion and its restore.
   */
  @Prop({ type: Object, default: undefined })
  preDeletionChannels?:
    | {
        globalPushEnabled?: boolean;
        globalEmailEnabled?: boolean;
        globalSmsEnabled?: boolean;
      }
    | undefined;

  @Prop({ type: Object, default: {} })
  quietHours?: {
    enabled: boolean;
    startTime: string; // HH:MM format
    endTime: string; // HH:MM format
    timezone: string;
  };

  @Prop({ type: [String], default: [] })
  deviceTokens!: string[];

  /** Explicit promotional consent (Apple 4.5.4), read through favoriteBackConsentOf. */
  @Prop({ type: NotificationConsentsSchema, default: undefined })
  consents?: NotificationConsents | undefined;

  /** Each consent decision with the text version shown, newest last (CONSENT_HISTORY_MAX). */
  @Prop({ type: [ConsentHistoryEntrySchema], default: undefined })
  consentHistory?: ConsentHistoryEntry[] | undefined;

  /**
   * The consents an account closure cleared, put back by a restore. Null when
   * the account had none. Present only between a closure and its restore.
   */
  @Prop({ type: Object, default: undefined })
  preDeletionConsents?: Record<string, unknown> | null | undefined;

  /**
   * What each device last reported, by token hash (never the token), the
   * NOTIFICATION_DEVICE_TOKENS_MAX most recent, in registration order.
   */
  @Prop({ type: [DeviceStateEntrySchema], default: [] })
  deviceState!: DeviceStateEntry[];

  /** The Tunis day `promotionalSends` holds places of the daily promotional cap for. */
  @Prop({ type: String, default: undefined })
  promotionalDay?: string | undefined;

  /**
   * The sends (`notification_sends` ids) holding a place of that day's cap;
   * its length is the count (`PromotionalCapService`). Keyed by send so a
   * place is taken and given back once per send, whichever worker runs it.
   */
  @Prop({ type: [Types.ObjectId], default: undefined })
  promotionalSends?: Types.ObjectId[] | undefined;

  @Prop()
  language?: string;

  @Prop()
  timezone?: string;

  @Prop({ type: Object, default: {} })
  locationPreferences?: {
    radius: number; // km
    enableNearbyOffers: boolean;
    savedLocations: Array<{
      name: string;
      latitude: number;
      longitude: number;
      radius: number;
    }>;
  };
  // createdAt and updatedAt are managed by Mongoose `timestamps: true`
  createdAt?: Date;
  updatedAt?: Date;
}

export const NotificationPreferenceSchema = SchemaFactory.createForClass(NotificationPreference);

NotificationPreferenceSchema.index({ deviceTokens: 1 });
