/**
 * The notification engine on a real replica set, for the send specs. Real:
 * every model, the facts loader, the recipient check, the settings, the cap,
 * the engine and `PushNotificationService.dispatch`. Stand-ins: FCM's `send`
 * (each spec's `jest.mock('firebase-admin/messaging')`), the Bull queue (a
 * recorder), Sentry, Firebase's set-up flag and the environment.
 */
import { EstablishmentStatus, OfferStatus, UserRole, UserStatus } from '@foodwaste/shared';
import { getQueueToken } from '@nestjs/bull';
import { ConfigService } from '@nestjs/config';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { type Collection, type Connection, Types } from 'mongoose';

import { FirebaseAdminService } from '../../src/common/services/firebase-admin.service';
import { SentryService } from '../../src/common/services/sentry.service';
import {
  Establishment,
  EstablishmentSchema,
} from '../../src/establishments/schemas/establishment.schema';
import {
  Favorite,
  FavoriteSchema,
  FavoriteType,
} from '../../src/favorites/schemas/favorite.schema';
import { ComebackEpisodes } from '../../src/notifications/engine/messages/favorite-back/episodes/comeback-episodes';
import { WavePlanner } from '../../src/notifications/engine/messages/favorite-back/episodes/wave-planner';
import { FavoriteBackFactsLoader } from '../../src/notifications/engine/messages/favorite-back/favorite-back-facts.loader';
import { FavoriteBackRecipientCheck } from '../../src/notifications/engine/messages/favorite-back/favorite-back-recipient.check';
import { EngineMessageHandlers } from '../../src/notifications/engine/messages/engine-message-handlers';
import { PriceReducedFactsLoader } from '../../src/notifications/engine/messages/price-reduced/price-reduced-facts.loader';
import { PriceReducedNoticeService } from '../../src/notifications/engine/messages/price-reduced/price-reduced-notice.service';
import { PriceReducedRecipientCheck } from '../../src/notifications/engine/messages/price-reduced/price-reduced-recipient.check';
import { NotificationEngine } from '../../src/notifications/engine/notification-engine.service';
import { PromotionalCapService } from '../../src/notifications/engine/promotional-cap.service';
import { EngineSettingsService } from '../../src/notifications/engine/settings/engine-settings.service';
import { NOTIFICATION_QUEUE } from '../../src/notifications/notifications.constants';
import { NotificationStatsService } from '../../src/notifications/outcomes/notification-stats.service';
import { OutcomeRecorder } from '../../src/notifications/outcomes/outcome-recorder';
import {
  NotificationEngineSettings,
  NotificationEngineSettingsSchema,
} from '../../src/notifications/schemas/notification-engine-settings.schema';
import {
  NotificationEngineState,
  NotificationEngineStateSchema,
} from '../../src/notifications/schemas/notification-engine-state.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from '../../src/notifications/schemas/notification-preference.schema';
import {
  NotificationSend,
  NotificationSendSchema,
} from '../../src/notifications/schemas/notification-send.schema';
import {
  NotificationStat,
  NotificationStatSchema,
} from '../../src/notifications/schemas/notification-stat.schema';
import {
  ComebackEpisode,
  ComebackEpisodeSchema,
} from '../../src/notifications/schemas/offer-comeback.schema';
import { PushNotificationService } from '../../src/notifications/services/push-notification.service';
import { hashToken } from '../../src/notifications/utils/push-device-result.util';
import { Offer, OfferSchema } from '../../src/offers/schemas/offer.schema';
import { Order, OrderSchema } from '../../src/orders/schemas/order.schema';
import { User, UserSchema } from '../../src/users/schemas/user.schema';

import { requireMongoTestUri } from './mongo-test-uri';

type Json = Record<string, unknown>;
const HOUR = 3_600_000;

export const oid = (id: string): Types.ObjectId => new Types.ObjectId(id);
/** FSI ... PDI, as the renderer isolates a shop name (and every value in Arabic). */
export const I = (text: string): string => `\u2068${text}\u2069`;
/** An FCM rejection; without a code it is a timeout or a reset (ambiguous). */
export const fcmError = (code?: string): Error =>
  Object.assign(new Error(code ?? 'socket hang up'), code !== undefined ? { code } : {});
/** The FCM stub's answer per token: an Error rejects, anything else is the message id `msg-<token>`. */
export const fcmAnswers =
  (byToken: Readonly<Record<string, Error>>) =>
  async (message: { token: string }): Promise<string> => {
    await Promise.resolve();
    const answer = byToken[message.token];
    if (answer !== undefined) {
      throw answer;
    }
    return `msg-${message.token}`;
  };

export interface Sendable {
  userId: string;
  offerId: string;
  shopId: string;
  ownerId: string;
  tokens: string[];
}

export interface SendableOptions {
  userId?: string;
  offer?: Json;
  shop?: Json;
  user?: Json;
  /** null: no preference document at all. */
  preference?: Json | null;
  /** null: no favourite. */
  favourite?: Json | null;
  tokens?: string[];
  /** Tokens whose device reported notifications denied by the OS. */
  denied?: string[];
}

export interface EngineHarness {
  engine: NotificationEngine;
  /** Plan 1C: committed comeback stamps become episodes. */
  episodes: ComebackEpisodes;
  /** Plan 1C: due episodes plan their next wave. */
  waves: WavePlanner;
  /** Plan 1C: what a sent push led to, once per row. */
  recorder: OutcomeRecorder;
  /** Plan 1C: the daily outcome counters. */
  stats: NotificationStatsService;
  factsLoader: FavoriteBackFactsLoader;
  /** The "price reduced" planner the dynamic-pricing sweep calls. */
  priceReduced: PriceReducedNoticeService;
  /** The real push sender, for a spec that sends an order push beside the engine. */
  push: PushNotificationService;
  /** The real settings service, for a spec that makes its store unreadable. */
  engineSettings: EngineSettingsService;
  queue: { add: jest.Mock };
  sentry: { captureMessage: jest.Mock; captureException: jest.Mock };
  /** What `ConfigService.get` answers (FEATURE_FAVORITE_BACK is "true" after each reset). */
  env: Record<string, string>;
  firebase: { ready: boolean };
  col(name: string): Collection;
  /** The harness's connection, for a spec that runs other services on the same database (fix wave 2, part P). */
  connection: Connection;
  /** A shop, an orderable offer (3 of 5 bags left, 7.00 instead of 12.00 TND, open from an hour ago to 3 hours on), a consumer who saved it, granted consent, one device. */
  sendable(now: Date, options?: SendableOptions): Promise<Sendable>;
  /** Another consumer who saved an existing offer (user, favourite, granted consent, one device); the options as for `sendable`. Returns the user id. */
  saver(
    offerId: string,
    now: Date,
    options?: Omit<SendableOptions, 'offer' | 'shop'>,
  ): Promise<string>;
  /** Plans the send for `dueAt`; fails the spec when the key refuses it. */
  planned(s: Sendable, dueAt: Date): Promise<string>;
  row(sendId: string): Promise<Json>;
  /** The cap counter: its day and how many sends hold a place in it. */
  promotional(userId: string): Promise<{ day: unknown; count: unknown }>;
  /** Stores a settings version as the admin routes would (Task 6). `object`: an `EngineSettings` interface has no index signature. */
  settingsVersion(version: number, settings: object, copy?: object): Promise<void>;
  reset(): Promise<void>;
  close(): Promise<void>;
}

const COLLECTIONS = [
  'notification_sends',
  'notification_preferences',
  'notification_engine_settings',
  'offers',
  'establishments',
  'users',
  'favorites',
  'orders',
  'offer_comebacks',
  'notification_engine_state',
  'notification_stats',
];

export async function engineHarness(dbName: string): Promise<EngineHarness> {
  const env: Record<string, string> = {};
  const firebase = { ready: true };
  const queue = { add: jest.fn() };
  const sentry = { captureMessage: jest.fn(), captureException: jest.fn() };
  const moduleRef = await Test.createTestingModule({
    imports: [
      MongooseModule.forRoot(requireMongoTestUri(), { dbName }),
      MongooseModule.forFeature([
        { name: NotificationSend.name, schema: NotificationSendSchema },
        { name: NotificationPreference.name, schema: NotificationPreferenceSchema },
        { name: NotificationEngineSettings.name, schema: NotificationEngineSettingsSchema },
        { name: Offer.name, schema: OfferSchema },
        { name: Establishment.name, schema: EstablishmentSchema },
        { name: User.name, schema: UserSchema },
        { name: Favorite.name, schema: FavoriteSchema },
        { name: Order.name, schema: OrderSchema },
        { name: ComebackEpisode.name, schema: ComebackEpisodeSchema },
        { name: NotificationEngineState.name, schema: NotificationEngineStateSchema },
        { name: NotificationStat.name, schema: NotificationStatSchema },
      ]),
    ],
    providers: [
      NotificationEngine,
      ComebackEpisodes,
      WavePlanner,
      OutcomeRecorder,
      NotificationStatsService,
      FavoriteBackFactsLoader,
      FavoriteBackRecipientCheck,
      PriceReducedFactsLoader,
      PriceReducedRecipientCheck,
      PriceReducedNoticeService,
      EngineMessageHandlers,
      EngineSettingsService,
      PromotionalCapService,
      PushNotificationService,
      { provide: getQueueToken(NOTIFICATION_QUEUE), useValue: queue },
      { provide: SentryService, useValue: sentry },
      { provide: FirebaseAdminService, useValue: { isInitialized: () => firebase.ready } },
      {
        provide: ConfigService,
        useValue: { get: (key: string, fallback?: unknown) => env[key] ?? fallback },
      },
    ],
  })
    .setLogger({
      log: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      debug: () => undefined,
      verbose: () => undefined,
    })
    .compile();
  const connection = moduleRef.get<Connection>(getConnectionToken());
  // The send key's partial unique index is what refuses a second plan.
  await connection.model(NotificationSend.name).init();
  await connection.model(NotificationEngineSettings.name).init();
  // The episode key's unique index is what makes a second discovery change nothing.
  await connection.model(ComebackEpisode.name).init();
  // The comeback sweep's index, for the spec that reads its query plan.
  await connection.model(Offer.name).init();
  // One counter document per day, type, wording and locale.
  await connection.model(NotificationStat.name).init();
  const col = (name: string) => connection.collection(name);

  const harness: EngineHarness = {
    engine: moduleRef.get(NotificationEngine),
    episodes: moduleRef.get(ComebackEpisodes),
    waves: moduleRef.get(WavePlanner),
    recorder: moduleRef.get(OutcomeRecorder),
    stats: moduleRef.get(NotificationStatsService),
    factsLoader: moduleRef.get(FavoriteBackFactsLoader),
    priceReduced: moduleRef.get(PriceReducedNoticeService),
    engineSettings: moduleRef.get(EngineSettingsService),
    push: moduleRef.get(PushNotificationService),
    queue,
    sentry,
    env,
    firebase,
    col,
    connection,

    async sendable(now, options = {}) {
      const ownerId = new Types.ObjectId();
      const shopId = new Types.ObjectId();
      const offerId = new Types.ObjectId();
      const userId = options.userId !== undefined ? oid(options.userId) : new Types.ObjectId();
      const tokens = options.tokens ?? ['tok-a'];
      await col('establishments').insertOne({
        _id: shopId,
        name: 'Le Délice',
        type: 'bakery',
        ownerId,
        status: EstablishmentStatus.ACTIVE,
        isActive: true,
        isDeleted: false,
        ...options.shop,
      });
      await col('offers').insertOne({
        _id: offerId,
        title: 'Surprise bag',
        establishmentId: shopId,
        merchantId: ownerId,
        status: OfferStatus.ACTIVE,
        isActive: true,
        isDeleted: false,
        totalQuantity: 5,
        reservedQuantity: 0,
        soldQuantity: 2,
        availableFrom: new Date(now.getTime() - HOUR),
        availableUntil: new Date(now.getTime() + 3 * HOUR),
        pickupTimeSlots: [{}],
        pricing: { originalPrice: 12, discountedPrice: 7, discountPercentage: 42, currency: 'TND' },
        ...options.offer,
      });
      await harness.saver(offerId.toHexString(), now, { ...options, userId: userId.toHexString() });
      return {
        userId: userId.toHexString(),
        offerId: offerId.toHexString(),
        shopId: shopId.toHexString(),
        ownerId: ownerId.toHexString(),
        tokens,
      };
    },

    async saver(offerId, now, options = {}) {
      const userId = options.userId !== undefined ? oid(options.userId) : new Types.ObjectId();
      const tokens = options.tokens ?? ['tok-a'];
      await col('users').insertOne({
        _id: userId,
        email: `${userId.toHexString()}@test.tn`,
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
        preferences: { language: 'en' },
        ...options.user,
      });
      if (options.favourite !== null) {
        await col('favorites').insertOne({
          userId,
          type: FavoriteType.OFFER,
          itemId: oid(offerId),
          isActive: true,
          preferences: { pushNotifications: true },
          ...options.favourite,
        });
      }
      if (options.preference !== null) {
        await col('notification_preferences').insertOne({
          userId,
          globalPushEnabled: true,
          globalEmailEnabled: true,
          globalSmsEnabled: false,
          channels: { offers: { push: true, email: false, sms: false } },
          consents: {
            favoriteBack: {
              status: 'granted',
              source: 'first_save_sheet',
              textVersion: 'sheet-v1',
              updatedAt: now,
            },
          },
          deviceTokens: tokens,
          deviceState: tokens.map(token => ({
            tokenHash: hashToken(token),
            osPermission: options.denied?.includes(token) === true ? 'denied' : 'granted',
            platform: 'android',
            updatedAt: now,
          })),
          ...options.preference,
        });
      }
      return userId.toHexString();
    },

    async planned(s, dueAt) {
      const result = await harness.engine.plan(
        { type: 'favorite_back', userId: s.userId, offerId: s.offerId, dueAt },
        dueAt,
      );
      if (!result.planned) {
        throw new Error(`The send key refused a plan: ${result.reason}`);
      }
      return result.sendId;
    },

    async row(sendId) {
      const found = await col('notification_sends').findOne({ _id: oid(sendId) });
      if (found === null) {
        throw new Error(`No send ${sendId}`);
      }
      return found as Json;
    },

    async promotional(userId) {
      const doc = await col('notification_preferences').findOne({ userId: oid(userId) });
      const sends: unknown = doc?.['promotionalSends'];
      return {
        day: doc?.['promotionalDay'],
        count: Array.isArray(sends) ? sends.length : undefined,
      };
    },

    async settingsVersion(version, settings, copy = {}) {
      await col('notification_engine_settings').insertOne({
        version,
        settings,
        copy,
        createdBy: new Types.ObjectId(),
        reason: 'spec',
        createdAt: new Date(),
      });
    },

    async reset() {
      await Promise.all(
        COLLECTIONS.map(async name => {
          await col(name).deleteMany({});
        }),
      );
      for (const key of Object.keys(env)) {
        delete env[key];
      }
      env['FEATURE_FAVORITE_BACK'] = 'true';
      firebase.ready = true;
      queue.add.mockReset();
      queue.add.mockResolvedValue({});
      sentry.captureMessage.mockReset();
      sentry.captureException.mockReset();
    },

    async close() {
      await connection.dropDatabase();
      await moduleRef.close();
    },
  };
  return harness;
}
