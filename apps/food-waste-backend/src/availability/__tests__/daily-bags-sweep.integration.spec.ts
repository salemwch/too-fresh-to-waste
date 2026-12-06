/**
 * The one-minute Surprise Bag sweep (`DailyBagsSweepService`) against a real
 * MongoDB replica set: the alert 20 minutes before a bag goes on sale, the
 * notice 15 minutes before an automatic one, and the automatic publication at
 * its time, through the same publication as the shop's own Publish. The
 * shop's decisions and what it reads go over real HTTP
 * (`DailyBagsController`, held to `openapi.json`). Real: the offers service's
 * publication, `NotificationService.sendNotification` with its preference
 * check and record, `PushNotificationService` and the preference rows.
 * Stubbed: FCM itself (`getMessaging().send`, the provider boundary). Only
 * `Date` is frozen, at a chosen minute of a Tunis day.
 *
 * Acceptance items 1, 2, 5, 6, 15 and 18 of
 * `.claude/work/merchant-daily-availability.md`, the technical-failure rule of
 * item 10 for the automatic publication, and: two sweeps at once send one
 * alert; a late sweep still alerts while it is useful and never after the
 * pickup; the owner and the shop's location managers each get it in their
 * own language.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/availability/__tests__/daily-bags-sweep
 */
import { DAY_FAILURE_CODES, UserRole, UserStatus } from '@foodwaste/shared';
import {
  HttpException,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { DateTime } from 'luxon';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { FeatureFlag } from '../../app-config/feature-flags';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { appError, type ErrorCode } from '../../common/errors';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SanitizationUtil } from '../../common/utils/sanitization.util';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import {
  NotificationSchema,
  type Notification,
} from '../../notifications/schemas/notification.schema';
import {
  NotificationPreferenceSchema,
  type NotificationPreference,
} from '../../notifications/schemas/notification-preference.schema';
import {
  NotificationTemplateSchema,
  type NotificationTemplate,
} from '../../notifications/schemas/notification-template.schema';
import type { EmailNotificationService } from '../../notifications/services/email-notification.service';
import { NotificationService } from '../../notifications/services/notification.service';
import { PushNotificationService } from '../../notifications/services/push-notification.service';
import { hashToken } from '../../notifications/utils/push-device-result.util';
import type { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import type { TemplateService } from '../../notifications/services/template.service';
import { NotificationTrigger } from '../../notifications/types/notification.types';
import { OffersService } from '../../offers/offers.service';
import {
  ListingOfferEvent,
  ListingOfferEventSchema,
  type ListingOfferEventDocument,
} from '../../offers/schemas/listing-offer-event.schema';
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import { User, UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import { BagListingsService } from '../bag-listings.service';
import { DailyBagAlertsService } from '../daily-bag-alerts.service';
import { DailyBagsController } from '../daily-bags.controller';
import { DailyBagsService } from '../daily-bags.service';
import { DailyBagsSweepService, type SweepSummary } from '../daily-bags-sweep.service';
import {
  BagListing,
  BagListingSchema,
  type BagListingDocument,
} from '../schemas/bag-listing.schema';
import {
  DailyAvailability,
  DailyAvailabilitySchema,
  type DailyAvailabilityDocument,
} from '../schemas/daily-availability.schema';
import { WEEKDAYS } from '../utils/bag-listing-setup.util';
import { shopMoment } from '../utils/day-plan.util';

import type { FidMessage, Message, TokenMessage } from 'firebase-admin/messaging';
import type { Queue } from 'bull';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: () => ({ send: mockFcmSend }),
}));

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

interface Reply {
  status: number;
  code: unknown;
  data: unknown;
}

/** Wednesday in Tunis. */
const TODAY = '2026-12-02';

const tunis = (hhmm: string, date = TODAY): Date =>
  DateTime.fromISO(`${date}T${hhmm}`, { zone: 'Africa/Tunis' }).toJSDate();

/** Only Date moves: the driver's timers must keep running. */
const clockAt = (hhmm: string, date = TODAY): void => {
  jest.useFakeTimers({
    now: tunis(hhmm, date),
    doNotFake: [
      'nextTick',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'hrtime',
      'performance',
      'queueMicrotask',
    ],
  });
};

/** Every day on, eight bags. */
const WEEK: Json = Object.fromEntries(WEEKDAYS.map(day => [day, { enabled: true, quantity: 8 }]));

const WEB = 'https://web.test';

const fcm = (code: string): Error => Object.assign(new Error(code), { code });

const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

/** A sweep that alerted no one and put nothing on sale. */
const NONE: SweepSummary = { prompts: 0, notices: 0, published: 0 };

describe('The Surprise Bag sweep: alerts and automatic publication (real MongoDB)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let listingModel: Model<BagListingDocument>;
  let dayModel: Model<DailyAvailabilityDocument>;
  let eventModel: Model<ListingOfferEventDocument>;
  let userModel: Model<UserDocument>;
  let preferencesModel: Model<NotificationPreference>;
  let notificationModel: Model<Notification>;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  let flags: Record<string, string> = {};
  let firebaseReady = true;
  let offersService: OffersService;
  let sweep: DailyBagsSweepService;
  /** The sweep's log, fresh for each test. */
  let sweepLog: ReturnType<typeof noop>;
  let alerts: DailyBagAlertsService;
  /** FCM's answer per device token; a token not listed is accepted. */
  let fcmAnswer: (token: string) => string | Error;
  const recordListing = jest.fn().mockResolvedValue(undefined);
  const invalidateNamespace = jest.fn().mockResolvedValue(undefined);

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const manager = new Types.ObjectId();
  const shop = new Types.ObjectId();
  const otherOwner = new Types.ObjectId();
  const otherShop = new Types.ObjectId();
  const otherManager = new Types.ObjectId();
  const suspendedManager = new Types.ObjectId();

  const OWNER: Caller = { userId: owner.toHexString(), role: UserRole.MERCHANT };

  /** Each person's one device. */
  const PHONE: Record<string, string> = {
    [owner.toHexString()]: 'owner-phone',
    [manager.toHexString()]: 'manager-laptop',
    [otherOwner.toHexString()]: 'other-owner-phone',
    [otherManager.toHexString()]: 'other-manager-phone',
    [suspendedManager.toHexString()]: 'suspended-manager-phone',
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `daily_bags_sweep_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
      // Unbuffered, as in daily-bags.integration.spec.ts: a frozen clock
      // makes Mongoose read its connection as disconnected.
      bufferCommands: false,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    listingModel = connection.model(
      BagListing.name,
      BagListingSchema,
    ) as unknown as Model<BagListingDocument>;
    dayModel = connection.model(
      DailyAvailability.name,
      DailyAvailabilitySchema,
    ) as unknown as Model<DailyAvailabilityDocument>;
    eventModel = connection.model(
      ListingOfferEvent.name,
      ListingOfferEventSchema,
    ) as unknown as Model<ListingOfferEventDocument>;
    userModel = connection.model(User.name, UserSchema) as unknown as Model<UserDocument>;
    preferencesModel = connection.model(
      'NotificationPreference',
      NotificationPreferenceSchema,
    ) as unknown as Model<NotificationPreference>;
    notificationModel = connection.model(
      'Notification',
      NotificationSchema,
    ) as unknown as Model<Notification>;
    const templateModel = connection.model(
      'NotificationTemplate',
      NotificationTemplateSchema,
    ) as unknown as Model<NotificationTemplate>;

    // A transaction cannot create a collection: every one it writes exists first.
    for (const m of [
      offerModel,
      establishmentModel,
      listingModel,
      dayModel,
      eventModel,
      userModel,
      preferencesModel,
      notificationModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    const config = {
      get: (key: string, fallback?: unknown) =>
        key === 'WEB_FRONTEND_URL' ? WEB : (flags[key] ?? fallback),
    };

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, {
      establishmentModel,
      cacheService: { del: jest.fn().mockResolvedValue(undefined) },
      logger: noop(),
    });

    const listings = Object.create(BagListingsService.prototype) as BagListingsService;
    Object.assign(listings, {
      bagListingModel: listingModel,
      establishmentsService,
      configService: config,
    });

    offersService = Object.create(OffersService.prototype) as OffersService;
    Object.assign(offersService, {
      offerModel,
      listingEventModel: eventModel,
      dayModel,
      establishmentsService,
      cacheService: { invalidateNamespace },
      streakService: { recordListing },
      logger: noop(),
    });

    const dailyBags = Object.create(DailyBagsService.prototype) as DailyBagsService;
    Object.assign(dailyBags, {
      dayModel,
      bagListingModel: listingModel,
      offerModel,
      listings,
      offersService,
    });

    const push = Object.create(PushNotificationService.prototype) as PushNotificationService;
    Object.assign(push, {
      preferencesModel,
      firebaseAdminService: { isInitialized: () => firebaseReady },
      logger: noop(),
    });
    const notifications = new NotificationService(
      notificationModel,
      preferencesModel,
      templateModel,
      push,
      {} as EmailNotificationService,
      {} as SmsNotificationService,
      {} as TemplateService,
      new EventEmitter2(),
      new SanitizationUtil(),
      {} as Queue,
    );
    Object.assign(notifications, { logger: noop() });

    alerts = new DailyBagAlertsService(dayModel, userModel, notifications, config as never);
    Object.assign(alerts, { logger: noop() });

    sweep = new DailyBagsSweepService(
      listingModel,
      dayModel,
      establishmentModel,
      offerModel,
      userModel,
      dailyBags,
      alerts,
      config as never,
    );
    Object.assign(sweep, { logger: noop() });

    const moduleRef = await Test.createTestingModule({
      controllers: [DailyBagsController],
      providers: [{ provide: DailyBagsService, useValue: dailyBags }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    // Generous: under Stryker's runners the first connection and index builds are slow.
  }, 180_000);

  afterAll(async () => {
    jest.useRealTimers();
    // A setup that failed leaves these unset; its own error is the one to read.
    await app?.close();
    await connection?.dropDatabase();
    await connection?.close();
  });

  /** A trading shop: approved, paid until well after the frozen day. */
  const tradingShop = (_id: Types.ObjectId, ownerId: Types.ObjectId, extra: Json = {}): Json => ({
    _id,
    ownerId,
    name: `Shop ${_id.toHexString().slice(-4)}`,
    type: 'bakery',
    phoneNumber: '+21671000000',
    status: EstablishmentStatus.ACTIVE,
    isActive: true,
    isDeleted: false,
    subscriptionStatus: 'paid',
    subscriptionExpiresAt: new Date('2027-06-01T00:00:00.000Z'),
    address: {
      street: '1 Rue de Marseille',
      city: 'Tunis',
      postalCode: '1000',
      country: 'TN',
      coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
    },
    ...extra,
  });

  const person = (
    _id: Types.ObjectId,
    role: UserRole,
    language: string,
    extra: Json = {},
  ): Json => ({
    _id,
    email: `${_id.toHexString()}@test.tn`,
    firstName: 'Test',
    lastName: 'Person',
    role,
    status: UserStatus.ACTIVE,
    preferences: { language },
    ...extra,
  });

  beforeEach(async () => {
    jest.useRealTimers();
    // First: in Jest 29 it also takes the implementation off every jest.fn().
    jest.restoreAllMocks();
    sweepLog = noop();
    Object.assign(sweep, { logger: sweepLog });
    flags = { [FeatureFlag.DAILY_AVAILABILITY]: 'true' };
    firebaseReady = true;
    fcmAnswer = token => `fcm-${token}`;
    mockFcmSend.mockReset();
    mockFcmSend.mockImplementation(async (message: TokenMessage) => {
      await Promise.resolve();
      const answer = fcmAnswer(message.token);
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    });
    recordListing.mockReset().mockResolvedValue(undefined);
    invalidateNamespace.mockReset().mockResolvedValue(undefined);
    for (const m of [
      offerModel,
      establishmentModel,
      listingModel,
      dayModel,
      eventModel,
      userModel,
      preferencesModel,
      notificationModel,
    ]) {
      await (m as unknown as Model<never>).collection.deleteMany({});
    }
    await establishmentModel.collection.insertMany([
      tradingShop(shop, owner),
      tradingShop(otherShop, otherOwner),
    ] as never[]);
    await userModel.collection.insertMany([
      person(owner, UserRole.MERCHANT, 'fr'),
      person(manager, UserRole.LOCATION_MANAGER, 'ar', { assignedEstablishmentId: shop }),
      person(otherOwner, UserRole.MERCHANT, 'en'),
      person(otherManager, UserRole.LOCATION_MANAGER, 'en', {
        assignedEstablishmentId: otherShop,
      }),
      person(suspendedManager, UserRole.LOCATION_MANAGER, 'en', {
        assignedEstablishmentId: shop,
        status: UserStatus.SUSPENDED,
      }),
    ] as never[]);
    await preferencesModel.collection.insertMany(
      Object.entries(PHONE).map(([userId, token]) => ({
        userId: new Types.ObjectId(userId),
        globalPushEnabled: true,
        deviceTokens: [token],
      })) as never[],
    );
    clockAt('17:00');
  });

  /** A complete, active bag: on sale at 18:30, pickup 19:00-21:00, eight bags a day. */
  async function bag(extra: Json = {}, establishmentId = shop): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    const doc: Json = {
      _id,
      establishmentId,
      name: 'Panier du soir',
      description: 'Viennoiseries et pains invendus de la journee.',
      categories: ['bakery'],
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      valuePromise: { originalPrice: 20, acceptedAt: new Date(), acceptedBy: owner },
      pickupWindow: { start: '19:00', end: '21:00' },
      saleTime: '18:30',
      weekly: WEEK,
      autoPublish: false,
      status: 'active',
      isDefault: false,
      revision: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...extra,
    };
    await listingModel.collection.insertOne(
      Object.fromEntries(Object.entries(doc).filter(([, value]) => value !== undefined)) as never,
    );
    return _id;
  }

  async function call(
    who: Caller,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: Json,
  ): Promise<Reply> {
    caller = who;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (res.ok) {
      await assertFetchContract(method, path, res);
    }
    const json = (await res.json().catch(() => ({}))) as Json;
    return { status: res.status, code: json['code'], data: json['data'] };
  }

  const dayPath = (id: Types.ObjectId, action = ''): string =>
    `/bag-listings/${id.toHexString()}/today${action}`;

  /** The bag as the shop's dashboard reads it today. */
  const todayOf = async (id: Types.ObjectId): Promise<Json> => {
    const r = await call(OWNER, 'GET', `/establishments/${shop.toHexString()}/bag-listings/today`);
    expect(r.status).toBe(200);
    const found = (r.data as Json[]).find(row => row['listingId'] === id.toHexString());
    if (!found) {
      throw new Error(`bag ${id.toHexString()} not in today's list`);
    }
    return found;
  };

  /** The sweep at `hhmm` of today. */
  const sweepAt = async (hhmm: string, date = TODAY): Promise<SweepSummary> => {
    clockAt(hhmm, date);
    const summary = await sweep.run();
    return summary;
  };

  /**
   * Every push sent so far: to which device (a phone's token or a browser's
   * Installation ID), what it said and, for a browser, where it opens (a
   * phone's message carries no link: the app opens the dashboard from `data`).
   */
  const pushes = (): Array<{
    token: string;
    title: string | undefined;
    body: string | undefined;
    link: string | undefined;
    trigger: string | undefined;
    listingId: string | undefined;
  }> =>
    mockFcmSend.mock.calls.map(([sent]) => {
      const message = sent as Message;
      const browser = 'fid' in message ? message : undefined;
      const phone = 'token' in message ? message : undefined;
      return {
        token: browser?.fid ?? phone?.token ?? '',
        title: phone?.notification?.title ?? browser?.webpush?.notification?.title,
        body: phone?.notification?.body ?? browser?.webpush?.notification?.body,
        link: browser?.webpush?.fcmOptions?.link,
        trigger: message.data?.['trigger'],
        listingId: message.data?.['listingId'],
      };
    });

  /** The person allowed alerts in a browser: their one device is an Installation ID. */
  const inBrowser = async (userId: Types.ObjectId): Promise<void> => {
    await preferencesModel.collection.updateOne({ userId }, {
      $set: {
        deviceState: [
          {
            tokenHash: hashToken(PHONE[userId.toHexString()] ?? ''),
            osPermission: 'granted',
            platform: 'web',
            updatedAt: new Date(),
          },
        ],
      },
    } as never);
  };

  const tokensSent = (): string[] =>
    pushes()
      .map(p => p.token)
      .sort();

  const offers = async (): Promise<Json[]> =>
    (await offerModel.collection.find({}).toArray()) as unknown as Json[];
  const days = async (): Promise<Json[]> =>
    (await dayModel.collection.find({}).toArray()) as unknown as Json[];

  async function snapshot(): Promise<Json> {
    return {
      days: await days(),
      offers: await offers(),
      listings: await listingModel.collection.find({}).sort({ _id: 1 }).toArray(),
      notifications: await notificationModel.collection.find({}).toArray(),
    };
  }

  // ─── Asks every day (acceptance 2) ─────────────────────────────────────────

  describe('a bag already on sale by hand before its alert', () => {
    it('gets no prompt, and an automatic one no notice and no second publication', async () => {
      const asks = await bag();
      const automatic = await bag({ autoPublish: true });
      clockAt('18:00');
      expect((await call(OWNER, 'POST', dayPath(asks, '/publish'))).status).toBe(200);
      expect((await call(OWNER, 'POST', dayPath(automatic, '/publish'))).status).toBe(200);
      const onSale = await snapshot();

      expect(await sweepAt('18:10')).toEqual(NONE);
      expect(await sweepAt('18:15')).toEqual(NONE);
      expect(await sweepAt('18:30')).toEqual(NONE);

      expect(pushes()).toEqual([]);
      expect(await offers()).toHaveLength(2);
      expect(await snapshot()).toEqual(onSale);
    });
  });

  describe('a bag that asks every day (acceptance 2)', () => {
    it('gets its alert at saleTime - 20, not a minute before; with no answer nothing goes on sale', async () => {
      const id = await bag();

      expect(await sweepAt('18:09')).toEqual(NONE);
      expect(pushes()).toEqual([]);
      expect(await days()).toEqual([]);

      expect(await sweepAt('18:10')).toEqual({ ...NONE, prompts: 1 });
      expect(tokensSent()).toEqual(['manager-laptop', 'owner-phone']);
      expect(pushes().every(p => p.trigger === NotificationTrigger.DAILY_BAG_PUBLISH_PROMPT)).toBe(
        true,
      );
      expect(pushes().every(p => p.listingId === id.toHexString())).toBe(true);
      expect(await sweepAt('18:11')).toEqual(NONE);

      await sweepAt('18:30');
      await sweepAt('18:31');
      await sweepAt('20:59');
      expect(await offers()).toEqual([]);
      expect((await todayOf(id))['state']).toBe('planned');
      expect(mockFcmSend).toHaveBeenCalledTimes(2);
    });

    it('the owner and the location manager each get it in their own language, opening the dashboard', async () => {
      await inBrowser(manager);
      await bag();

      await sweepAt('18:10');

      const sent = pushes();
      const toOwner = sent.find(p => p.token === 'owner-phone');
      const toManager = sent.find(p => p.token === 'manager-laptop');
      // A phone opens the dashboard from the message's data, not from a link.
      expect(toOwner).toMatchObject({
        title: 'Publier vos paniers surprise ?',
        link: undefined,
      });
      expect(toOwner?.body).toContain('Panier du soir');
      expect(toOwner?.body).toContain('18:30');
      expect(toOwner?.body).toBe(
        'Panier du soir : paniers prévus pour 18:30 : 8. Ouvrez votre tableau de bord et touchez Publier pour les mettre en vente.',
      );
      expect(toManager).toMatchObject({
        title: 'هل تنشر أكياسك المفاجئة؟',
        link: `${WEB}/ar/merchant/dashboard`,
      });
      expect(toManager?.body).toContain('18:30');
    });

    it('nobody outside the shop, and no suspended manager, is alerted', async () => {
      await bag();

      await sweepAt('18:10');

      expect(tokensSent()).toEqual(['manager-laptop', 'owner-phone']);
    });

    it('an English reader gets the English alert', async () => {
      await userModel.collection.updateMany(
        { _id: { $in: [owner, manager] } },
        { $set: { 'preferences.language': 'xx' } },
      );
      await inBrowser(manager);
      await bag();

      await sweepAt('18:10');

      expect(pushes().find(p => p.token === 'owner-phone')?.title).toBe(
        'Publish your Surprise Bags?',
      );
      expect(pushes().find(p => p.token === 'manager-laptop')).toMatchObject({
        title: 'Publish your Surprise Bags?',
        link: `${WEB}/en/merchant/dashboard`,
      });
    });

    it('a quantity set for today is the one the alert names', async () => {
      const id = await bag();
      clockAt('18:00');
      expect((await call(OWNER, 'PATCH', dayPath(id), { quantity: 3 })).status).toBe(200);

      await sweepAt('18:10');

      const body = pushes().find(p => p.token === 'owner-phone')?.body ?? '';
      expect(body).toContain(': 3.');
      expect(body).not.toContain(': 8.');
    });

    it('the shop answers Yes after the alert: on sale with that number, and no second alert', async () => {
      const id = await bag();
      await sweepAt('18:10');
      clockAt('18:12');
      expect((await call(OWNER, 'POST', dayPath(id, '/publish'), {})).status).toBe(200);

      await sweepAt('18:13');
      await sweepAt('18:30');

      expect(await offers()).toHaveLength(1);
      expect(mockFcmSend).toHaveBeenCalledTimes(2);
    });

    it('a bag that asks every day gets no automatic notice', async () => {
      await bag();

      await sweepAt('18:15');
      await sweepAt('18:16');

      expect(pushes().every(p => p.trigger === NotificationTrigger.DAILY_BAG_PUBLISH_PROMPT)).toBe(
        true,
      );
    });
  });

  // ─── Automatic (acceptance 1) ──────────────────────────────────────────────

  describe('an automatic bag (acceptance 1)', () => {
    it('gets its notice at saleTime - 15 and goes on sale at saleTime with the scheduled quantity, once', async () => {
      const id = await bag({ autoPublish: true });

      await sweepAt('18:10');
      await sweepAt('18:14');
      expect(pushes()).toEqual([]);

      expect(await sweepAt('18:15')).toEqual({ ...NONE, notices: 1 });
      expect(tokensSent()).toEqual(['manager-laptop', 'owner-phone']);
      expect(pushes().every(p => p.trigger === NotificationTrigger.DAILY_BAG_AUTO_NOTICE)).toBe(
        true,
      );

      await sweepAt('18:29');
      expect(await offers()).toEqual([]);

      expect(await sweepAt('18:30')).toEqual({ ...NONE, published: 1 });
      const [offer] = await offers();
      expect(offer).toMatchObject({
        status: OfferStatus.ACTIVE,
        totalQuantity: 8,
        merchantId: owner,
        establishmentId: shop,
        listingId: id,
        availabilityDate: TODAY,
      });
      expect((await todayOf(id))['state']).toBe('published');
      expect(recordListing).toHaveBeenCalledTimes(1);

      expect(await sweepAt('18:31')).toEqual(NONE);
      await sweepAt('20:00');
      expect(await offers()).toHaveLength(1);
      expect(mockFcmSend).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['prompt', {}, '18:10'],
      ['notice', { autoPublish: true }, '18:15'],
    ] as const)(
      "a browser's %s is urgent and tagged per bag, day and alert, so two bags never replace each other",
      async (kind, extra, at) => {
        await inBrowser(manager);
        const first = await bag(extra);
        const second = await bag(extra);

        await sweepAt(at);

        const toBrowser = mockFcmSend.mock.calls
          .map(([message]) => message as Message)
          .filter((message): message is FidMessage => 'fid' in message);
        expect(toBrowser.map(message => message.fid)).toEqual(['manager-laptop', 'manager-laptop']);
        expect(toBrowser.map(message => message.webpush?.notification?.['tag']).sort()).toEqual(
          [
            `daily-bag-${first.toHexString()}-${TODAY}-${kind}`,
            `daily-bag-${second.toHexString()}-${TODAY}-${kind}`,
          ].sort(),
        );
        for (const message of toBrowser) {
          expect(message.webpush?.notification).toMatchObject({
            requireInteraction: true,
            vibrate: expect.any(Array),
          });
          expect(message.webpush?.headers).toEqual({ Urgency: 'high' });
          expect(message.webpush?.fcmOptions?.link).toBe(`${WEB}/ar/merchant/dashboard`);
        }
        // The owner's phone keeps its token message.
        expect(tokensSent().filter(token => token === 'owner-phone')).toHaveLength(2);
      },
    );

    it('the notice says when it goes on sale, in each reader’s language', async () => {
      await inBrowser(manager);
      await bag({ autoPublish: true });

      await sweepAt('18:15');

      expect(pushes().find(p => p.token === 'owner-phone')?.title).toBe(
        'Vos paniers surprise sont bientôt en vente',
      );
      expect(pushes().find(p => p.token === 'owner-phone')?.body).toContain('18:30');
      expect(pushes().find(p => p.token === 'manager-laptop')).toMatchObject({
        title: 'أكياسك المفاجئة ستُعرض للبيع قريبًا',
        link: `${WEB}/ar/merchant/dashboard`,
      });
      expect(pushes().find(p => p.token === 'manager-laptop')?.body).toContain('18:30');
    });

    it('the record each alert leaves is a merchant notice, filed under the shop and its owner', async () => {
      await bag({ autoPublish: true });

      await sweepAt('18:15');

      const stored = await notificationModel.collection.find({}).toArray();
      expect(stored).toHaveLength(2);
      expect(
        stored.every(row => row['trigger'] === NotificationTrigger.DAILY_BAG_AUTO_NOTICE),
      ).toBe(true);
      expect(stored.every(row => String(row['establishmentId']) === shop.toHexString())).toBe(true);
      expect(stored.map(row => String(row['userId'])).sort()).toEqual(
        [owner.toHexString(), manager.toHexString()].sort(),
      );
    });

    it('today’s quantity beats the week’s', async () => {
      const id = await bag({ autoPublish: true });
      clockAt('18:00');
      expect((await call(OWNER, 'PATCH', dayPath(id), { quantity: 5 })).status).toBe(200);

      await sweepAt('18:30');

      expect((await offers())[0]).toMatchObject({ totalQuantity: 5 });
    });

    it('acts as the shop owner: the owner’s offer and streak', async () => {
      await bag({ autoPublish: true });

      await sweepAt('18:30');

      expect((await offers())[0]).toMatchObject({ merchantId: owner });
      expect(recordListing).toHaveBeenCalledTimes(1);
    });

    it('an automatic bag gets no prompt to publish', async () => {
      await bag({ autoPublish: true });

      await sweepAt('18:10');
      await sweepAt('18:14');

      expect(pushes()).toEqual([]);
    });

    it('a day the week leaves off: no notice and nothing on sale', async () => {
      const id = await bag({
        autoPublish: true,
        weekly: { ...WEEK, wednesday: { enabled: false, quantity: 8 } },
      });

      await sweepAt('18:15');
      await sweepAt('18:30');

      expect(pushes()).toEqual([]);
      expect(await offers()).toEqual([]);
      expect((await todayOf(id))['state']).toBe('not_scheduled');
    });

    // Today's quantity beats the week: a day the week leaves off, given a
    // quantity for today, is `adjusted` and goes on sale at the bag's own sale time.
    const DAY_OFF = { ...WEEK, wednesday: { enabled: false, quantity: 8 } };

    it('a day the week leaves off, given a quantity for today: the alert names it', async () => {
      const id = await bag({ weekly: DAY_OFF });
      clockAt('18:00');
      expect((await call(OWNER, 'PATCH', dayPath(id), { quantity: 4 })).status).toBe(200);

      expect(await sweepAt('18:09')).toEqual(NONE);
      expect(await sweepAt('18:10')).toEqual({ ...NONE, prompts: 1 });

      expect(tokensSent()).toEqual(['manager-laptop', 'owner-phone']);
      expect(pushes().find(p => p.token === 'owner-phone')?.body).toContain(': 4.');
      await sweepAt('18:30');
      expect(await offers()).toEqual([]);
      expect((await todayOf(id))['state']).toBe('adjusted');
    });

    it('an automatic bag on a day the week leaves off, given a quantity: its notice, then on sale with it', async () => {
      const id = await bag({ autoPublish: true, weekly: DAY_OFF });
      clockAt('18:00');
      expect((await call(OWNER, 'PATCH', dayPath(id), { quantity: 4 })).status).toBe(200);

      expect(await sweepAt('18:15')).toEqual({ ...NONE, notices: 1 });
      expect(await sweepAt('18:29')).toEqual(NONE);
      expect(await sweepAt('18:30')).toEqual({ ...NONE, published: 1 });

      const [offer] = await offers();
      expect(offer).toMatchObject({ listingId: id, totalQuantity: 4, availabilityDate: TODAY });
      expect((await todayOf(id))['state']).toBe('published');
    });

    it('a day the week leaves off, paused with no quantity: still nothing', async () => {
      const id = await bag({ autoPublish: true, weekly: DAY_OFF });
      clockAt('18:00');
      expect((await call(OWNER, 'PATCH', dayPath(id, '/pause'), {})).status).toBe(200);

      expect(await sweepAt('18:15')).toEqual(NONE);
      expect(await sweepAt('18:30')).toEqual(NONE);
      expect(pushes()).toEqual([]);
      expect(await offers()).toEqual([]);
    });

    it('another day’s quantity does not reach today', async () => {
      const id = await bag({ autoPublish: true, weekly: DAY_OFF });
      await dayModel.collection.insertOne({
        listingId: id,
        establishmentId: shop,
        date: '2026-12-01',
        quantity: 4,
        skipped: false,
      } as never);

      expect(await sweepAt('18:15')).toEqual(NONE);
      expect(await sweepAt('18:30')).toEqual(NONE);
      expect(await offers()).toEqual([]);
    });

    it('a bag switched off, with a quantity for today: no alert, nothing on sale', async () => {
      const id = await bag({ autoPublish: true, weekly: DAY_OFF });
      clockAt('18:00');
      expect((await call(OWNER, 'PATCH', dayPath(id), { quantity: 4 })).status).toBe(200);
      await listingModel.collection.updateOne({ _id: id }, { $set: { status: 'inactive' } });

      expect(await sweepAt('18:15')).toEqual(NONE);
      expect(await sweepAt('18:30')).toEqual(NONE);
      expect(pushes()).toEqual([]);
      expect(await offers()).toEqual([]);
    });

    it('a shop not allowed to sell: the day fails with the reason, once, and no notice was sent', async () => {
      await establishmentModel.collection.updateOne(
        { _id: shop },
        { $set: { ordersPause: { at: new Date(), by: owner } } },
      );
      const id = await bag({ autoPublish: true });
      const publications = jest.spyOn(offersService, 'publishFromListing');

      expect(await sweepAt('18:15')).toEqual(NONE);
      expect(pushes()).toEqual([]);

      expect(await sweepAt('18:30')).toEqual(NONE);
      await sweepAt('18:31');

      expect(await offers()).toEqual([]);
      expect(publications).toHaveBeenCalledTimes(1);
      // A refusal is the shop's answer, not a failure of the sweep.
      expect(sweepLog.error).not.toHaveBeenCalled();
      expect(await todayOf(id)).toMatchObject({
        state: 'failed',
        failure: { code: 'SHOP_PAUSED' },
      });
    });

    it('a stopped store gets neither alert', async () => {
      await establishmentModel.collection.updateOne(
        { _id: shop },
        { $set: { subscriptionStatus: 'suspended' } },
      );
      await bag();
      await bag({ autoPublish: true, name: 'Panier auto' });

      expect(await sweepAt('18:10')).toEqual(NONE);
      expect(await sweepAt('18:15')).toEqual(NONE);

      expect(pushes()).toEqual([]);
    });

    it.each([UserStatus.PENDING, UserStatus.SUSPENDED, UserStatus.BLOCKED])(
      'a shop whose owner is %s gets neither alert, before its hold is even written',
      async status => {
        await userModel.collection.updateOne({ _id: owner }, { $set: { status } });
        await bag();
        await bag({ autoPublish: true, name: 'Panier auto' });

        expect(await sweepAt('18:10')).toEqual(NONE);
        expect(await sweepAt('18:15')).toEqual(NONE);

        expect(pushes()).toEqual([]);
      },
    );

    it('a shop held for its owner, its owner suspended, gets neither alert', async () => {
      await userModel.collection.updateOne(
        { _id: owner },
        { $set: { status: UserStatus.SUSPENDED } },
      );
      await establishmentModel.collection.updateOne(
        { _id: shop },
        { $set: { ownerHold: { at: new Date(), status: UserStatus.SUSPENDED } } },
      );
      await bag();
      await bag({ autoPublish: true, name: 'Panier auto' });

      expect(await sweepAt('18:10')).toEqual(NONE);
      expect(await sweepAt('18:15')).toEqual(NONE);

      expect(pushes()).toEqual([]);
    });

    it('a hold left behind by an owner ACTIVE again costs neither alert nor the sale, which lifts it', async () => {
      await establishmentModel.collection.updateOne(
        { _id: shop },
        { $set: { ownerHold: { at: new Date(), status: UserStatus.SUSPENDED } } },
      );
      await bag();
      await bag({ autoPublish: true, name: 'Panier auto' });

      expect(await sweepAt('18:10')).toEqual({ ...NONE, prompts: 1 });
      expect(await sweepAt('18:15')).toEqual({ ...NONE, notices: 1 });
      expect(await sweepAt('18:30')).toEqual({ ...NONE, published: 1 });

      expect(await offers()).toHaveLength(1);
      const stored = await establishmentModel.collection.findOne({ _id: shop });
      expect(stored).not.toHaveProperty('ownerHold');
    });

    it('a closed shop gets neither alert and nothing on sale, even one still approved and paid', async () => {
      await establishmentModel.collection.updateOne({ _id: shop }, { $set: { isDeleted: true } });
      await bag();
      await bag({ autoPublish: true, name: 'Panier auto' });

      expect(await sweepAt('18:10')).toEqual(NONE);
      expect(await sweepAt('18:15')).toEqual(NONE);
      expect(await sweepAt('18:30')).toEqual(NONE);

      expect(pushes()).toEqual([]);
      expect(await offers()).toEqual([]);
    });

    it('a shop an administrator stopped publishing today gets neither alert', async () => {
      await establishmentModel.collection.updateOne(
        { _id: shop },
        { $set: { publishingStop: { date: TODAY, at: new Date(), by: new Types.ObjectId() } } },
      );
      await bag();
      await bag({ autoPublish: true, name: 'Panier auto' });

      await sweepAt('18:10');
      await sweepAt('18:15');

      expect(pushes()).toEqual([]);
    });
  });

  // ─── The owner's account (the automatic publication acts as the owner) ─────

  describe('an automatic bag whose owner account is not active', () => {
    it.each([UserStatus.SUSPENDED, UserStatus.BLOCKED, UserStatus.DELETED])(
      'owner %s: nothing on sale; the day fails with DAILY_BAG_OWNER_INACTIVE, once, no try spent',
      async status => {
        await userModel.collection.updateOne({ _id: owner }, { $set: { status } });
        const id = await bag({ autoPublish: true });
        const publications = jest.spyOn(offersService, 'publishFromListing');

        expect(await sweepAt('18:30')).toEqual(NONE);
        expect(await sweepAt('18:31')).toEqual(NONE);

        expect(publications).not.toHaveBeenCalled();
        expect(await offers()).toEqual([]);
        const [day] = await days();
        expect(day).not.toHaveProperty('autoAttempts');
        expect(day?.['failure']).toMatchObject({
          code: 'DAILY_BAG_OWNER_INACTIVE',
          at: expect.any(Date),
        });
        expect(sweepLog.error).not.toHaveBeenCalled();
        expect(await todayOf(id)).toMatchObject({
          state: 'failed',
          failure: { code: 'DAILY_BAG_OWNER_INACTIVE' },
        });
      },
    );

    it('an active owner: on sale as before', async () => {
      await bag({ autoPublish: true });

      expect(await sweepAt('18:30')).toEqual({ ...NONE, published: 1 });
      expect(await offers()).toHaveLength(1);
    });

    it('an active owner, in a run that also alerts another bag: on sale as before', async () => {
      await bag({ autoPublish: true });
      await bag({ saleTime: '18:50' });

      expect(await sweepAt('18:30')).toEqual({ ...NONE, prompts: 1, published: 1 });
      expect(await offers()).toHaveLength(1);
    });

    it('a day failed only by the hold goes on sale at the next run once the owner is ACTIVE again; no Publish while held', async () => {
      await userModel.collection.updateOne(
        { _id: owner },
        { $set: { status: UserStatus.PENDING } },
      );
      const id = await bag({ autoPublish: true });

      expect(await sweepAt('18:30')).toEqual(NONE);
      expect(await todayOf(id)).toMatchObject({
        state: 'failed',
        failure: { code: 'DAILY_BAG_OWNER_INACTIVE' },
      });
      // Held: nothing it can tap puts the bags on sale.
      expect((await todayOf(id))['actions']).not.toContain('publish');
      expect(await sweepAt('18:31')).toEqual(NONE);
      expect(await offers()).toEqual([]);

      // The owner confirms their email address (ACTIVE): Retry is back, and
      // the next run puts the bags on sale without it.
      await userModel.collection.updateOne({ _id: owner }, { $set: { status: UserStatus.ACTIVE } });
      expect((await todayOf(id))['actions']).toContain('publish');
      expect(await sweepAt('18:32')).toEqual({ ...NONE, published: 1 });

      expect(await offers()).toHaveLength(1);
      const [day] = await days();
      expect(day).not.toHaveProperty('failure');
      expect(day?.['offerId']).toEqual((await offers())[0]?.['_id']);
    });

    it('a day failed for another reason stays failed when the owner is ACTIVE', async () => {
      const id = await bag({ autoPublish: true });
      await dayModel.collection.insertOne({
        listingId: id,
        establishmentId: shop,
        date: TODAY,
        skipped: false,
        failure: { code: 'DAILY_BAG_PUBLISH_FAILED', at: new Date() },
      } as never);

      expect(await sweepAt('18:31')).toEqual(NONE);
      expect(await offers()).toEqual([]);

      // The claim refuses it too, whatever its caller read: only the hold's
      // failure is open to the automatic publication again.
      const dailyBags = (sweep as unknown as { dailyBags: DailyBagsService }).dailyBags;
      const listing = await listingModel.findById(id).lean().exec();
      clockAt('18:32');
      await expect(
        dailyBags.publishOnSchedule(listing as never, shopMoment(new Date()), {
          userId: owner.toHexString(),
          role: UserRole.MERCHANT,
        }),
      ).resolves.toBe(false);
      expect(await offers()).toEqual([]);
      const [day] = await days();
      expect(day?.['failure']).toMatchObject({ code: 'DAILY_BAG_PUBLISH_FAILED' });
    });

    it("the shop's own Publish while held is refused, and the day records the hold's reason", async () => {
      await userModel.collection.updateOne(
        { _id: owner },
        { $set: { status: UserStatus.SUSPENDED } },
      );
      const id = await bag();
      clockAt('18:20');

      const r = await call(OWNER, 'POST', dayPath(id, '/publish'));

      expect(r.status).toBe(403);
      expect(r.code).toBe('DAILY_BAG_OWNER_INACTIVE');
      expect(await offers()).toEqual([]);
      const [day] = await days();
      expect(day?.['failure']).toMatchObject({ code: 'DAILY_BAG_OWNER_INACTIVE' });
      // The hold was written by that Publish: it reads the owner now.
      const stored = await establishmentModel.collection.findOne({ _id: shop });
      expect(stored?.['ownerHold']).toMatchObject({ status: UserStatus.SUSPENDED });
    });

    it("the refusal is written to that bag's day of today only", async () => {
      await userModel.collection.updateOne(
        { _id: owner },
        { $set: { status: UserStatus.SUSPENDED } },
      );
      const id = await bag({ autoPublish: true });
      const otherBag = await bag();
      const earlier = { listingId: id, establishmentId: shop, date: '2026-12-01', skipped: false };
      const other = { listingId: otherBag, establishmentId: shop, date: TODAY, skipped: false };
      // Written first, so a write that lost its filter would land on them.
      await dayModel.collection.insertMany([earlier, other] as never[]);

      expect(await sweepAt('18:30')).toEqual(NONE);

      const stored = await dayModel.collection.find({}).sort({ _id: 1 }).toArray();
      expect(stored).toHaveLength(3);
      expect(stored[0]).not.toHaveProperty('failure');
      expect(stored[1]).not.toHaveProperty('failure');
      expect(stored[2]).toMatchObject({
        listingId: id,
        date: TODAY,
        failure: { code: 'DAILY_BAG_OWNER_INACTIVE' },
      });
    });
  });

  // ─── A run that crosses the end of the pickup ──────────────────────────────

  describe('a run that writes after the pickup ended', () => {
    it('started at 23:59 for a pickup ending at midnight, writing after it: DAILY_BAG_WINDOW_OVER, recorded, nothing on sale', async () => {
      const id = await bag({
        autoPublish: true,
        saleTime: '22:00',
        pickupWindow: { start: '22:30', end: '00:00' },
      });
      const publications = jest.spyOn(offersService, 'publishFromListing');
      // The run reads the clock at 23:59; its publication reads the bag past midnight.
      const findById = listingModel.findById.bind(listingModel);
      jest.spyOn(listingModel, 'findById').mockImplementationOnce(((...args: never[]) => {
        clockAt('00:00', '2026-12-03');
        return (findById as (...a: never[]) => unknown)(...args);
      }) as never);

      expect(await sweepAt('23:59')).toEqual(NONE);

      expect(publications).not.toHaveBeenCalled();
      expect(await offers()).toEqual([]);
      const day = await dayModel.collection.findOne({ listingId: id, date: TODAY });
      expect(day?.['failure']).toMatchObject({ code: 'DAILY_BAG_WINDOW_OVER' });
      expect(day).not.toHaveProperty('offerId');
      expect(sweepLog.error).not.toHaveBeenCalled();
    });
  });

  // ─── A technical failure of the automatic publication (acceptance 10) ──────

  describe('a technical failure of the automatic publication', () => {
    it('is retried at most 3 times, then the day is failed; Retry still publishes', async () => {
      const id = await bag({ autoPublish: true });
      // Stored first, so a claim or a failure that lost its filter lands on them.
      const yesterday = { listingId: id, establishmentId: shop, date: '2026-12-01' };
      const elsewhere = {
        listingId: new Types.ObjectId(),
        establishmentId: otherShop,
        date: TODAY,
      };
      await dayModel.collection.insertMany([{ ...yesterday }, { ...elsewhere }] as never[]);
      const publications = jest
        .spyOn(offersService, 'publishFromListing')
        .mockRejectedValue(new Error('connection reset'));

      expect(await sweepAt('18:30')).toEqual(NONE);
      expect((await todayOf(id))['state']).toBe('planned');
      expect(sweepLog.error).toHaveBeenCalledWith(
        `Daily bag publish failed for bag ${id.toHexString()}: connection reset`,
        expect.any(String),
      );
      await sweepAt('18:31');
      expect((await todayOf(id))['state']).toBe('planned');
      await sweepAt('18:32');
      // The third failed try fails the day itself, with no fourth sweep needed.
      expect(await todayOf(id)).toMatchObject({
        state: 'failed',
        failure: { code: 'DAILY_BAG_PUBLISH_FAILED' },
      });
      await sweepAt('18:33');
      await sweepAt('18:34');

      expect(publications).toHaveBeenCalledTimes(3);
      const untouched = [
        await dayModel.collection.findOne(yesterday),
        await dayModel.collection.findOne({ listingId: elsewhere.listingId }),
      ];
      for (const row of untouched) {
        expect(row).not.toBeNull();
        expect(row).not.toHaveProperty('autoAttempts');
        expect(row).not.toHaveProperty('failure');
      }
      expect(await todayOf(id)).toMatchObject({
        state: 'failed',
        failure: { code: 'DAILY_BAG_PUBLISH_FAILED' },
      });
      expect(await offers()).toEqual([]);

      publications.mockRestore();
      clockAt('18:40');
      expect((await call(OWNER, 'POST', dayPath(id, '/publish'), {})).status).toBe(200);
      expect(await todayOf(id)).toMatchObject({ state: 'published' });
      expect(await todayOf(id)).not.toHaveProperty('failure');
    });

    it('a failure then a success: on sale, with no failure left', async () => {
      const id = await bag({ autoPublish: true });
      jest
        .spyOn(offersService, 'publishFromListing')
        .mockRejectedValueOnce(new Error('connection reset'));

      await sweepAt('18:30');
      await sweepAt('18:31');

      expect(await offers()).toHaveLength(1);
      expect(await todayOf(id)).toMatchObject({ state: 'published' });
      expect(await todayOf(id)).not.toHaveProperty('failure');
    });

    it('a server error answered by the publication counts as technical', async () => {
      const id = await bag({ autoPublish: true });
      const { InternalServerErrorException } = await import('@nestjs/common');
      jest
        .spyOn(offersService, 'publishFromListing')
        .mockRejectedValue(new InternalServerErrorException());

      await sweepAt('18:30');
      await sweepAt('18:31');
      await sweepAt('18:32');

      expect(await todayOf(id)).toMatchObject({
        state: 'failed',
        failure: { code: 'DAILY_BAG_PUBLISH_FAILED' },
      });
    });

    // DAY_FAILURE_CODES: a refusal the shop cannot act on today is recorded as
    // the publication's failure, once, not as its own code; no retry.
    it.each<[string, number]>([
      ['OFFER_SLOT_ORDER', 400],
      ['OFFER_NOT_YOURS', 403],
      ['ESTABLISHMENT_NOT_FOUND', 404],
      ['OFFER_CHANGED', 409],
    ])('a refusal %s (%i) is recorded as DAILY_BAG_PUBLISH_FAILED', async (code, status) => {
      const id = await bag({ autoPublish: true });
      const publications = jest
        .spyOn(offersService, 'publishFromListing')
        .mockRejectedValue(new HttpException(appError(code as ErrorCode), status));

      await sweepAt('18:30');
      await sweepAt('18:31');

      expect(publications).toHaveBeenCalledTimes(1);
      expect(await offers()).toEqual([]);
      expect(await todayOf(id)).toMatchObject({
        state: 'failed',
        failure: { code: 'DAILY_BAG_PUBLISH_FAILED' },
      });
      expect(DAY_FAILURE_CODES).not.toContain(code);
    });

    it('a sweep that finds the attempts used up with no failure written marks the day failed', async () => {
      const id = await bag({ autoPublish: true });
      await dayModel.collection.insertOne({
        listingId: id,
        establishmentId: shop,
        date: TODAY,
        skipped: false,
        autoAttempts: 3,
      } as never);
      const publications = jest.spyOn(offersService, 'publishFromListing');

      expect(await sweepAt('18:35')).toEqual(NONE);

      expect(publications).not.toHaveBeenCalled();
      expect(await todayOf(id)).toMatchObject({
        state: 'failed',
        failure: { code: 'DAILY_BAG_PUBLISH_FAILED' },
      });
    });
  });

  // ─── A pause (acceptance 5) ────────────────────────────────────────────────

  describe('a pause before publication (acceptance 5)', () => {
    it.each([
      ['automatic', true],
      ['asks every day', false],
    ])('%s: no alert, nothing on sale', async (_name, autoPublish) => {
      const id = await bag({ autoPublish });
      clockAt('18:00');
      expect((await call(OWNER, 'PATCH', dayPath(id, '/pause'), {})).status).toBe(200);

      for (const hhmm of ['18:10', '18:15', '18:30', '18:31', '20:00']) {
        await sweepAt(hhmm);
      }

      expect(pushes()).toEqual([]);
      expect(await offers()).toEqual([]);
      expect((await todayOf(id))['state']).toBe('paused');
    });

    it('a pause after the notice: nothing goes on sale', async () => {
      const id = await bag({ autoPublish: true });
      await sweepAt('18:15');
      clockAt('18:20');
      expect((await call(OWNER, 'PATCH', dayPath(id, '/pause'), {})).status).toBe(200);

      await sweepAt('18:30');

      expect(await offers()).toEqual([]);
      expect((await todayOf(id))['state']).toBe('paused');
    });

    it('resumed before the sale time, it goes on sale', async () => {
      const id = await bag({ autoPublish: true });
      clockAt('18:00');
      await call(OWNER, 'PATCH', dayPath(id, '/pause'), {});
      await call(OWNER, 'PATCH', dayPath(id, '/resume'), {});

      await sweepAt('18:30');

      expect(await offers()).toHaveLength(1);
    });
  });

  // ─── Switched off (acceptance 6) ───────────────────────────────────────────

  describe('a deactivated bag (acceptance 6)', () => {
    it.each([
      ['automatic', true],
      ['asks every day', false],
    ])('%s: no alert, nothing on sale, no day written', async (_name, autoPublish) => {
      await bag({ autoPublish, status: 'inactive' });

      for (const hhmm of ['18:10', '18:15', '18:30']) {
        await sweepAt(hhmm);
      }

      expect(pushes()).toEqual([]);
      expect(await offers()).toEqual([]);
      expect(await days()).toEqual([]);
    });

    it('a bag still to set up: no alert, nothing on sale', async () => {
      await bag({ autoPublish: true, status: 'setup_needed', valuePromise: undefined });

      for (const hhmm of ['18:10', '18:15', '18:30']) {
        await sweepAt(hhmm);
      }

      expect(pushes()).toEqual([]);
      expect(await offers()).toEqual([]);
    });

    it('an active bag whose promise no longer matches its price: no alert, nothing on sale', async () => {
      await bag({
        autoPublish: true,
        valuePromise: { originalPrice: 30, acceptedAt: new Date(), acceptedBy: owner },
      });

      for (const hhmm of ['18:15', '18:30']) {
        await sweepAt(hhmm);
      }

      expect(pushes()).toEqual([]);
      expect(await offers()).toEqual([]);
    });
  });

  // ─── Once (acceptance 15) ──────────────────────────────────────────────────

  describe('each alert at most once per bag per day (acceptance 15)', () => {
    it('every minute of the window sends it once', async () => {
      await bag();

      for (let minute = 10; minute < 30; minute += 1) {
        await sweepAt(`18:${String(minute).padStart(2, '0')}`);
      }

      expect(tokensSent()).toEqual(['manager-laptop', 'owner-phone']);
    });

    it('two bags of one shop each get their own', async () => {
      const first = await bag();
      const second = await bag({ name: 'Panier sucre' });

      await sweepAt('18:10');
      await sweepAt('18:11');

      expect(pushes().filter(p => p.listingId === first.toHexString())).toHaveLength(2);
      expect(pushes().filter(p => p.listingId === second.toHexString())).toHaveLength(2);
    });

    it('a new day gets a new alert', async () => {
      await bag();

      await sweepAt('18:10');
      await sweepAt('18:10', '2026-12-03');

      expect(mockFcmSend).toHaveBeenCalledTimes(4);
      expect(await days()).toHaveLength(2);
    });

    it('nobody to tell: the claim is kept, nobody recorded as reached, not counted, logged once', async () => {
      // The owner and the manager leave ACTIVE after the sweep read the owner
      // and before the alert reads its recipients: a shop whose owner is not
      // ACTIVE when the sweep reads it gets no alert at all.
      const send = alerts.send.bind(alerts);
      jest.spyOn(alerts, 'send').mockImplementation(async (...args) => {
        await userModel.collection.updateMany(
          { _id: { $in: [owner, manager] } },
          { $set: { status: UserStatus.SUSPENDED } },
        );
        const sent = await send(...args);
        return sent;
      });
      const id = await bag();
      const log = noop();
      Object.assign(alerts, { logger: log });

      expect(await sweepAt('18:10')).toEqual(NONE);
      expect(await sweepAt('18:11')).toEqual(NONE);

      expect(pushes()).toEqual([]);
      const [day] = await days();
      expect(day?.['prompt']).toEqual({ sentAt: expect.any(Date), attempts: 1, reached: [] });
      expect(log.warn).toHaveBeenCalledTimes(1);
      const [warning] = log.warn.mock.calls[0] as [string];
      expect(warning).toContain(id.toHexString());
      expect(warning).toContain(String(day?.['_id']));
      expect(warning).toContain(TODAY);
    });

    it('a permanent failure is not retried: no device, alerts turned off, push not set up', async () => {
      await preferencesModel.collection.updateOne(
        { userId: owner },
        { $set: { deviceTokens: [] } },
      );
      await preferencesModel.collection.updateOne(
        { userId: manager },
        { $set: { globalPushEnabled: false } },
      );
      await bag();

      await sweepAt('18:10');
      await sweepAt('18:11');
      await sweepAt('18:12');

      expect(mockFcmSend).not.toHaveBeenCalled();
      const [day] = await days();
      expect(day?.['prompt']).toMatchObject({ attempts: 1, sentAt: expect.any(Date) });
    });

    it('the merchant notices switch turned off is a permanent answer too', async () => {
      await preferencesModel.collection.updateOne(
        { userId: owner },
        { $set: { channels: { admin: { push: false } } } },
      );
      await bag();

      await sweepAt('18:10');
      await sweepAt('18:11');

      expect(tokensSent()).toEqual(['manager-laptop']);
    });

    it('push not set up on the server: not retried', async () => {
      firebaseReady = false;
      await bag();

      await sweepAt('18:10');
      firebaseReady = true;
      await sweepAt('18:11');

      expect(mockFcmSend).not.toHaveBeenCalled();
    });

    it('a transient failure is retried at most 3 times in all', async () => {
      fcmAnswer = () => fcm('messaging/server-unavailable');
      await bag();

      for (const hhmm of ['18:10', '18:11', '18:12', '18:13', '18:14']) {
        await sweepAt(hhmm);
      }

      expect(tokensSent()).toEqual([
        'manager-laptop',
        'manager-laptop',
        'manager-laptop',
        'owner-phone',
        'owner-phone',
        'owner-phone',
      ]);
      // Spent: held as sent, so nothing claims it again.
      expect((await days())[0]?.['prompt']).toMatchObject({
        attempts: 3,
        sentAt: expect.any(Date),
      });
    });

    it('an alert whose tries are spent is never claimed again, even with no claim held', async () => {
      const id = await bag();
      await dayModel.collection.insertOne({
        listingId: id,
        establishmentId: shop,
        date: TODAY,
        prompt: { sentAt: null, attempts: 3 },
      } as never);

      const sent = await alerts.send({
        kind: 'prompt',
        listingId: id,
        establishmentId: shop,
        ownerId: owner,
        date: TODAY,
        name: 'Panier du soir',
        quantity: 8,
        saleTime: '18:30',
      });

      expect(sent).toBe(false);
      expect(mockFcmSend).not.toHaveBeenCalled();
    });

    it('a retry goes only to whoever it has not reached', async () => {
      let ownerDown = true;
      fcmAnswer = token =>
        token === 'owner-phone' && ownerDown ? fcm('messaging/internal-error') : `fcm-${token}`;
      const id = await bag();
      // Stored first, so a write that lost its filter lands on it.
      await dayModel.collection.insertOne({
        listingId: new Types.ObjectId(),
        establishmentId: otherShop,
        date: TODAY,
        prompt: { sentAt: new Date(), attempts: 1 },
      } as never);

      await sweepAt('18:10');
      ownerDown = false;
      await sweepAt('18:11');
      await sweepAt('18:12');

      expect(tokensSent()).toEqual(['manager-laptop', 'owner-phone', 'owner-phone']);
      expect((await dayModel.collection.findOne({ listingId: id }))?.['prompt']).toMatchObject({
        attempts: 2,
      });
    });

    it('a transient failure is not retried once the alert is no longer useful', async () => {
      fcmAnswer = () => fcm('messaging/server-unavailable');
      await bag();

      await sweepAt('18:29');
      await sweepAt('18:30');

      expect(mockFcmSend).toHaveBeenCalledTimes(2);
    });

    it('two sweeps at once send one alert', async () => {
      await bag();
      await bag({ autoPublish: true, name: 'Panier auto', saleTime: '18:25' });

      clockAt('18:10');
      const runs = await Promise.all([sweep.run(), sweep.run(), sweep.run()]);

      // One prompt (18:30 bag) and one notice (18:25 bag), each to two people.
      expect(mockFcmSend).toHaveBeenCalledTimes(4);
      expect(runs.reduce((sum, r) => sum + r.prompts, 0)).toBe(1);
      expect(runs.reduce((sum, r) => sum + r.notices, 0)).toBe(1);
    });

    it('two sweeps at once at the sale time put the bags on sale once', async () => {
      await bag({ autoPublish: true });

      clockAt('18:30');
      const runs = await Promise.all([sweep.run(), sweep.run()]);

      expect(await offers()).toHaveLength(1);
      expect(runs.reduce((sum, r) => sum + r.published, 0)).toBe(1);
    });
  });

  // ─── A late sweep ──────────────────────────────────────────────────────────

  describe('a late sweep (the process was down)', () => {
    it('still sends the alert while it is useful, never at or after the sale time', async () => {
      await bag();
      await bag({ autoPublish: true, name: 'Panier auto' });

      await sweepAt('18:29');
      expect(mockFcmSend).toHaveBeenCalledTimes(4);

      mockFcmSend.mockClear();
      await bag({ name: 'Panier trop tard' });
      await sweepAt('18:30');
      // The automatic bag goes on sale; the new bag's alert is no longer useful.
      expect(mockFcmSend).not.toHaveBeenCalled();
      expect(await offers()).toHaveLength(1);
    });

    it('an automatic bag still goes on sale until the pickup ends, without its notice', async () => {
      await bag({ autoPublish: true });

      await sweepAt('20:59');

      expect(pushes()).toEqual([]);
      expect((await offers())[0]).toMatchObject({ status: OfferStatus.ACTIVE, totalQuantity: 8 });
    });

    it('after the pickup ends: no alert, nothing on sale, no day written, not even read', async () => {
      await bag({ autoPublish: true });
      await bag({ name: 'Panier manuel' });
      const dayReads = jest.spyOn(dayModel, 'find');

      await sweepAt('21:00');
      await sweepAt('23:59');

      // Only the read of the quantities given for today: no bag is due, so no bag day is read.
      // `find`'s overloads type the recorded calls as `[]`; each call's first argument is its filter.
      const filters = dayReads.mock.calls.map(call => (call as unknown[])[0] ?? {});
      expect(filters.map(filter => Object.keys(filter).sort())).toEqual([
        ['date', 'quantity'],
        ['date', 'quantity'],
      ]);
      expect(pushes()).toEqual([]);
      expect(await offers()).toEqual([]);
      expect(await days()).toEqual([]);
    });

    it('a pickup ending at midnight still publishes at 23:59', async () => {
      await bag({
        autoPublish: true,
        saleTime: '22:00',
        pickupWindow: { start: '22:30', end: '00:00' },
      });

      await sweepAt('23:59');

      expect(await offers()).toHaveLength(1);
    });

    it('a sale time minutes after midnight: the alert from the start of the day', async () => {
      await bag({ saleTime: '00:10', pickupWindow: { start: '00:15', end: '01:00' } });

      await sweepAt('00:00');

      expect(tokensSent()).toEqual(['manager-laptop', 'owner-phone']);
    });
  });

  // ─── Feature switch (acceptance 18) ────────────────────────────────────────

  describe('with the feature off (acceptance 18)', () => {
    it('the sweep changes nothing and sends nothing', async () => {
      await bag();
      await bag({ autoPublish: true, name: 'Panier auto' });
      flags = {};
      const before = await snapshot();

      for (const hhmm of ['18:10', '18:15', '18:30', '20:00']) {
        await sweepAt(hhmm);
      }

      expect(await snapshot()).toEqual(before);
      expect(mockFcmSend).not.toHaveBeenCalled();
    });

    it('any value but "true" is off', async () => {
      await bag({ autoPublish: true });
      flags = { [FeatureFlag.DAILY_AVAILABILITY]: 'TRUE' };

      await sweepAt('18:30');

      expect(await offers()).toEqual([]);
    });
  });

  // ─── Its two reads every minute go through their indexes ──────────────────

  describe('the reads every run makes, through their indexes', () => {
    type Row = Record<string, unknown>;
    /** A query the sweep built, as far as explaining it again needs. */
    interface SentQuery {
      getFilter: () => Row;
      clone: () => { explain: (verbosity: string) => PromiseLike<unknown> };
    }

    /** Every IXSCAN stage of a plan, however deep (an $or has one per branch). */
    const indexScans = (stage: Row): Row[] => {
      const own = stage['stage'] === 'IXSCAN' ? [stage] : [];
      const children = [
        ...(stage['inputStage'] ? [stage['inputStage'] as Row] : []),
        ...((stage['inputStages'] ?? []) as Row[]),
      ];
      return [...own, ...children.flatMap(indexScans)];
    };

    /** The queries `model.find` is sent during one run at 18:10. */
    async function sentDuringRun(model: Model<never>): Promise<SentQuery[]> {
      const sent: SentQuery[] = [];
      const real = model.find.bind(model) as unknown as (...args: unknown[]) => SentQuery;
      jest.spyOn(model, 'find').mockImplementation(((...args: unknown[]) => {
        const query = real(...args);
        sent.push(query);
        return query;
      }) as never);
      await sweepAt('18:10');
      return sent;
    }

    async function winningPlan(query: SentQuery | undefined): Promise<Row> {
      expect(query).toBeDefined();
      const explained = (await query?.clone().explain('queryPlanner')) as Row | Row[];
      const plan = (Array.isArray(explained) ? explained[0] : explained) as Row;
      return (plan['queryPlanner'] as Row)['winningPlan'] as Row;
    }

    beforeEach(async () => {
      // Enough of each to give the planner a choice: bags off today, other
      // days' quantities, and today's.
      for (let i = 0; i < 5; i += 1) {
        const id = await bag({ name: `Panier ${i}` });
        await dayModel.collection.insertMany([
          { listingId: id, establishmentId: shop, date: '2026-12-01', quantity: 3, skipped: false },
          { listingId: id, establishmentId: shop, date: TODAY, skipped: false },
        ] as never[]);
      }
      const given = await bag({ weekly: { ...WEEK, wednesday: { enabled: false, quantity: 5 } } });
      await dayModel.collection.insertOne({
        listingId: given,
        establishmentId: shop,
        date: TODAY,
        quantity: 4,
        skipped: false,
      } as never);
    });

    it("today's days given a quantity: daily_availability_day_quantity, not a scan", async () => {
      const sent = await sentDuringRun(dayModel as unknown as Model<never>);

      const query = sent.find(q => 'quantity' in q.getFilter());
      const winning = await winningPlan(query);

      expect(JSON.stringify(winning)).not.toContain('COLLSCAN');
      const scans = indexScans(winning);
      expect(scans.length).toBeGreaterThan(0);
      for (const scan of scans) {
        expect(scan['indexName']).toBe('daily_availability_day_quantity');
      }
    });

    it('the active bags due today: through an index (bag_listings_status, or the $or branches), not a scan', async () => {
      const sent = await sentDuringRun(listingModel as unknown as Model<never>);

      const query = sent.find(q => q.getFilter()['status'] === 'active');
      const winning = await winningPlan(query);

      expect(JSON.stringify(winning)).not.toContain('COLLSCAN');
      const scans = indexScans(winning);
      expect(scans.length).toBeGreaterThan(0);
      for (const scan of scans) {
        expect(['bag_listings_status', '_id_']).toContain(scan['indexName']);
      }
    });
  });

  it('one bag failing does not stop the others', async () => {
    const broken = await bag({ autoPublish: true, name: 'Panier casse' });
    await bag({ autoPublish: true });
    const real = offersService.publishFromListing.bind(offersService);
    jest
      .spyOn(offersService, 'publishFromListing')
      .mockImplementation(async (day, actor, session) => {
        if (String(day.listingId) === broken.toHexString()) {
          throw new Error('connection reset');
        }
        const published = await real(day, actor, session);
        return published;
      });

    await sweepAt('18:30');

    expect(await offers()).toHaveLength(1);
  });
});
