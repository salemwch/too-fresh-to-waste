/**
 * `POST /offers` with `publish`: the merchant's create form puts the offer on
 * sale at once ("Publish now") or saves a draft ("Save as draft"), owner
 * 2026-12-02, over real HTTP against a real MongoDB replica set, through the
 * real `RolesGuard`, exception filter and validation pipe.
 *
 * Publishing at creation is a Publish Now in the same request: the same
 * checks (`assertMayChangeStatus`, `publishGate`) before anything is written,
 * so a refusal answers with the gate's own code and stores nothing; saved
 * ACTIVE with `publishedAt` and the sale claim in one transaction, so a shop
 * pause landing at the same moment conflicts with it and one side retries;
 * then the discovery lists and the owner's listing streak. Without `publish`,
 * or with false, the offer is a draft exactly as before.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/offers/__tests__/offer-create-publish
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { ShopPauseController } from '../../availability/shop-pause.controller';
import { ShopPauseService } from '../../availability/shop-pause.service';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { OffersController } from '../offers.controller';
import { OffersService } from '../offers.service';
import { OfferSchema, OfferStatus, type OfferDocument } from '../schemas/offer.schema';
import { publishingDayOf } from '../utils/publish-gate.util';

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
  data: Json;
  /** The validation pipe's field list on a 400 VALIDATION_FAILED. */
  errors?: unknown;
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

describe('Creating an offer that goes on sale at once (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let offers: OffersService;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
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
  const otherMerchant = new Types.ObjectId();
  const manager = new Types.ObjectId();
  const shop = new Types.ObjectId();
  const otherShop = new Types.ObjectId();

  const as = (
    role: UserRole,
    userId = new Types.ObjectId(),
    assigned?: Types.ObjectId,
  ): Caller => ({
    userId: userId.toHexString(),
    role,
    ...(assigned ? { assignedEstablishmentId: assigned.toHexString() } : {}),
  });

  const OWNER = as(UserRole.MERCHANT, owner);
  const MANAGER = as(UserRole.LOCATION_MANAGER, manager, shop);
  const OTHER_MERCHANT = as(UserRole.MERCHANT, otherMerchant);
  const OTHER_MANAGER = as(UserRole.LOCATION_MANAGER, new Types.ObjectId(), otherShop);
  const ADMIN = as(UserRole.ADMIN);
  const CONSUMER = as(UserRole.CONSUMER);

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offer_create_publish_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    const userModel = connection.model('User', UserSchema);

    // A transaction cannot create a collection: every one it writes exists first.
    for (const m of [offerModel, establishmentModel, userModel] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, {
      establishmentModel,
      cacheService: { del: jest.fn().mockResolvedValue(undefined) },
      logger: noop(),
    });

    offers = Object.create(OffersService.prototype) as OffersService;
    Object.assign(offers, {
      offerModel,
      establishmentsService,
      cacheService: { invalidateNamespace },
      streakService: { recordListing },
      logger: noop(),
    });

    const shopPause = Object.create(ShopPauseService.prototype) as ShopPauseService;
    Object.assign(shopPause, {
      establishmentModel,
      establishmentsService,
      offersService: offers,
      logger: noop(),
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [OffersController, ShopPauseController],
      providers: [
        { provide: OffersService, useValue: offers },
        { provide: ShopPauseService, useValue: shopPause },
        {
          provide: SupabaseStorageService,
          useValue: {
            uploadFiles: jest
              .fn()
              .mockResolvedValue([{ downloadURL: 'https://cdn.test/offers/a.jpg' }]),
          },
        },
      ],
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
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  /** A trading shop: approved, paid for 30 more days. */
  const tradingShop = (_id: Types.ObjectId, ownerId: Types.ObjectId, extra: Json = {}): Json => ({
    _id,
    ownerId,
    name: `Shop ${_id.toHexString().slice(-4)}`,
    type: 'bakery',
    status: EstablishmentStatus.ACTIVE,
    isActive: true,
    isDeleted: false,
    subscriptionStatus: 'paid',
    subscriptionExpiresAt: new Date(Date.now() + 30 * DAY_MS),
    saleRevision: 0,
    address: {
      street: '1 Rue de Marseille',
      city: 'Tunis',
      postalCode: '1000',
      country: 'TN',
      coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
    },
    ...extra,
  });

  beforeEach(async () => {
    recordListing.mockClear();
    invalidateNamespace.mockClear();
    await offerModel.collection.deleteMany({});
    await establishmentModel.collection.deleteMany({});
    await establishmentModel.collection.insertMany([
      tradingShop(shop, owner),
      tradingShop(otherShop, otherMerchant),
    ] as never[]);
  });

  /** What the web create panel sends, for `shop`, its pickup an hour from now. */
  const createBody = (extra: Json = {}): Json => ({
    title: 'Panier du soir',
    description: 'Viennoiseries et pain du jour, a recuperer avant la fermeture.',
    establishmentId: shop.toHexString(),
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8 },
    totalQuantity: 4,
    availableFrom: new Date(Date.now() + HOUR_MS).toISOString(),
    availableUntil: new Date(Date.now() + 3 * HOUR_MS).toISOString(),
    pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00' }],
    isPickupToday: true,
    timezone: 'Africa/Tunis',
    ...extra,
  });

  /** A created offer's body is held to `packages/shared/openapi.json` (`assertFetchContract`). */
  const replyOf = async (res: Response, created = false): Promise<Reply> => {
    if (created && res.ok) {
      await assertFetchContract('POST', '/offers', res);
    }
    const json = (await res.json().catch(() => ({}))) as Json;
    return {
      status: res.status,
      code: json['code'],
      data: (json['data'] ?? {}) as Json,
      ...(json['errors'] !== undefined && { errors: json['errors'] }),
    };
  };

  async function send(
    who: Caller,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: Json,
  ): Promise<Reply> {
    caller = who;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const reply = await replyOf(res, method === 'POST' && path === '/offers');
    return reply;
  }

  const create = async (who: Caller, extra: Json = {}): Promise<Reply> => {
    const r = await send(who, 'POST', '/offers', createBody(extra));
    return r;
  };

  /** The form `dashboardService.createSurpriseBag` builds when an image is attached. */
  async function createMultipart(who: Caller, publish: string): Promise<Reply> {
    caller = who;
    const form = new FormData();
    form.append('images', new Blob([Buffer.from('fake-jpeg')], { type: 'image/jpeg' }), 'a.jpg');
    for (const [key, value] of Object.entries(createBody({ publish }))) {
      if (key === 'pricing') {
        for (const [pk, pv] of Object.entries(value as Json)) {
          form.append(`pricing[${pk}]`, String(pv));
        }
      } else if (key === 'pickupTimeSlots') {
        (value as Record<string, string>[]).forEach((slot, i) => {
          form.append(`pickupTimeSlots[${i}][startTime]`, String(slot['startTime']));
          form.append(`pickupTimeSlots[${i}][endTime]`, String(slot['endTime']));
        });
      } else {
        form.append(key, String(value));
      }
    }
    const res = await fetch(`${base}/offers`, { method: 'POST', body: form });
    const reply = await replyOf(res, true);
    return reply;
  }

  const pauseShop = async (who: Caller = OWNER): Promise<Reply> => {
    const r = await send(who, 'PATCH', `/establishments/${shop.toHexString()}/orders/pause`, {});
    return r;
  };

  const storedOffers = async (): Promise<Json[]> => {
    const docs = (await offerModel.collection.find({}).toArray()) as unknown as Json[];
    return docs;
  };

  const onlyStored = async (): Promise<Json> => {
    const docs = await storedOffers();
    expect(docs).toHaveLength(1);
    return docs[0] as Json;
  };

  const storedShop = async (): Promise<Json> => {
    const doc = (await establishmentModel.collection.findOne({
      _id: shop,
    } as never)) as unknown as Json;
    return doc;
  };

  const setShop = async (fields: Json): Promise<void> => {
    await establishmentModel.collection.updateOne({ _id: shop }, { $set: fields } as never);
  };

  const refusal = (r: Reply) => ({ status: r.status, code: r.code });

  /** An administrator's cancel today stopped the shop's publications (`Establishment.publishingStop`). */
  const STOPPED_TODAY = {
    publishingStop: {
      date: publishingDayOf(new Date()),
      at: new Date(),
      by: new Types.ObjectId(),
      offerId: new Types.ObjectId(),
    },
  };
  const PAUSED = { ordersPause: { at: new Date(Date.now() - HOUR_MS), by: owner } };

  // ─── Publish now ──────────────────────────────────────────────────────────

  describe('publish: true', () => {
    it('saves the offer on sale: ACTIVE, visible, published now, and answers it', async () => {
      const before = Date.now();

      const res = await create(OWNER, { publish: true });

      expect(res.status).toBe(201);
      expect(res.data).toMatchObject({ status: OfferStatus.ACTIVE, isActive: true });
      const doc = await onlyStored();
      expect(doc['status']).toBe(OfferStatus.ACTIVE);
      expect(doc['isActive']).toBe(true);
      const publishedAt = doc['publishedAt'] as Date;
      expect(publishedAt).toBeInstanceOf(Date);
      expect(publishedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(String(res.data['id'])).toBe(String(doc['_id']));
      expect(doc['publish']).toBeUndefined();
      // The shop's owner, as for every offer made by hand.
      expect(String(doc['merchantId'])).toBe(owner.toHexString());
    });

    it('a customer sees it at once', async () => {
      const created = await create(OWNER, { publish: true });

      const seen = await send(CONSUMER, 'GET', `/offers/${String(created.data['id'])}`);

      expect(seen.status).toBe(200);
      expect(seen.data['status']).toBe(OfferStatus.ACTIVE);
    });

    it("counts once for the owner's listing streak and moves the discovery lists", async () => {
      await create(OWNER, { publish: true });

      expect(recordListing).toHaveBeenCalledTimes(1);
      expect(recordListing).toHaveBeenCalledWith(owner.toHexString());
      expect(invalidateNamespace).toHaveBeenCalledWith('offers:featured:');
      expect(invalidateNamespace).toHaveBeenCalledWith('offers:urgent:');
    });

    it('claims the shop for the sale in the same write (`saleRevision`)', async () => {
      await create(OWNER, { publish: true });

      expect((await storedShop())['saleRevision']).toBe(1);
    });

    it("the shop's location manager publishes it, and it counts for the owner's streak", async () => {
      const res = await create(MANAGER, { publish: true });

      expect(res.status).toBe(201);
      expect((await onlyStored())['status']).toBe(OfferStatus.ACTIVE);
      expect(recordListing).toHaveBeenCalledTimes(1);
      expect(recordListing).toHaveBeenCalledWith(owner.toHexString());
    });

    it('sent by the multipart form as "true" (with an image)', async () => {
      const res = await createMultipart(OWNER, 'true');

      expect(res.status).toBe(201);
      const doc = await onlyStored();
      expect(doc['status']).toBe(OfferStatus.ACTIVE);
      expect(doc['publishedAt']).toBeInstanceOf(Date);
      expect(doc['images']).toEqual(['https://cdn.test/offers/a.jpg']);
    });

    it('several at once in one shop all go on sale: a retried transaction inserts its offer again', async () => {
      const replies = await Promise.all(
        Array.from({ length: 6 }, async (_, i) => {
          const res = await create(OWNER, { publish: true, totalQuantity: i + 1 });
          return res;
        }),
      );

      expect(replies.map(r => r.status)).toEqual(Array(6).fill(201));
      const docs = await storedOffers();
      expect(docs).toHaveLength(6);
      expect(docs.every(d => d['status'] === OfferStatus.ACTIVE)).toBe(true);
      expect(new Set(docs.map(d => String(d['_id'])))).toEqual(
        new Set(replies.map(r => String(r.data['id']))),
      );
      expect((await storedShop())['saleRevision']).toBe(6);
      expect(recordListing).toHaveBeenCalledTimes(6);
    });
  });

  // ─── Save as draft ────────────────────────────────────────────────────────

  describe('a draft, as before', () => {
    it.each<[string, Json]>([
      ['publish absent', {}],
      ['publish: false', { publish: false }],
    ])('%s: saved DRAFT, not published, no streak, the shop not claimed', async (_label, extra) => {
      const res = await create(OWNER, extra);

      expect(res.status).toBe(201);
      expect(res.data['status']).toBe(OfferStatus.DRAFT);
      const doc = await onlyStored();
      expect(doc['status']).toBe(OfferStatus.DRAFT);
      expect(doc['publishedAt']).toBeUndefined();
      expect(recordListing).not.toHaveBeenCalled();
      expect((await storedShop())['saleRevision']).toBe(0);
    });

    it('sent by the multipart form as "false"', async () => {
      const res = await createMultipart(OWNER, 'false');

      expect(res.status).toBe(201);
      expect((await onlyStored())['status']).toBe(OfferStatus.DRAFT);
    });

    // What `create` keeps of the form whichever button sent it: the pickup
    // day flags as sent, and wall times with no zone read in Tunis (UTC+1).
    it.each<[string, boolean]>([
      ['a draft', false],
      ['an offer on sale', true],
    ])(
      '%s keeps the pickup day as sent and reads times in Tunis by default',
      async (_l, publish) => {
        const day = new Date(Date.now() + 2 * 24 * HOUR_MS).toISOString().slice(0, 10);

        const res = await create(OWNER, {
          publish,
          availableFrom: `${day}T10:00:00`,
          availableUntil: `${day}T12:00:00`,
          timezone: undefined,
          isPickupToday: false,
          isPickupTomorrow: true,
        });

        expect(res.status).toBe(201);
        const doc = await onlyStored();
        expect((doc['availableFrom'] as Date).toISOString()).toBe(`${day}T09:00:00.000Z`);
        expect((doc['availableUntil'] as Date).toISOString()).toBe(`${day}T11:00:00.000Z`);
        expect(doc['isPickupToday']).toBe(false);
        expect(doc['isPickupTomorrow']).toBe(true);
      },
    );

    it('a customer does not see it', async () => {
      const created = await create(OWNER, { publish: false });

      const seen = await send(CONSUMER, 'GET', `/offers/${String(created.data['id'])}`);

      expect(refusal(seen)).toEqual({ status: 404, code: 'OFFER_NOT_FOUND' });
    });
  });

  // ─── Refusals ─────────────────────────────────────────────────────────────

  describe('refused before anything is written', () => {
    it.each<[string, Json, string, boolean]>([
      [
        'a shop awaiting approval',
        { status: EstablishmentStatus.PENDING },
        'ESTABLISHMENT_PENDING_APPROVAL',
        true,
      ],
      [
        'a suspended subscription',
        { subscriptionStatus: 'suspended', subscriptionExpiresAt: new Date(Date.now() - DAY_MS) },
        'TRIAL_EXPIRED',
        false,
      ],
      ['a paused shop', PAUSED, 'SHOP_PAUSED', true],
      [
        'a shop whose publishing an administrator stopped today',
        STOPPED_TODAY,
        'SHOP_PUBLISHING_STOPPED',
        true,
      ],
    ])(
      "%s: 403 with the gate's code and no offer stored; a draft is saved there only if one was before",
      async (_label, shopState, code, draftAllowed) => {
        await setShop(shopState);

        const res = await create(OWNER, { publish: true });

        expect(refusal(res)).toEqual({ status: 403, code });
        expect(await storedOffers()).toEqual([]);
        expect((await storedShop())['saleRevision']).toBe(0);
        expect(recordListing).not.toHaveBeenCalled();
        expect(invalidateNamespace).not.toHaveBeenCalled();

        const draft = await create(OWNER, { publish: false });
        expect(draft.status).toBe(draftAllowed ? 201 : 403);
      },
    );

    it('a window that has already ended: 400 OFFER_WINDOW_PASSED, as Publish Now answers it', async () => {
      const res = await create(OWNER, {
        publish: true,
        availableFrom: new Date(Date.now() - 90 * 1000).toISOString(),
        availableUntil: new Date(Date.now() - 30 * 1000).toISOString(),
      });

      expect(refusal(res)).toEqual({ status: 400, code: 'OFFER_WINDOW_PASSED' });
      expect(await storedOffers()).toEqual([]);
    });

    it.each<[string, Caller, { status: number; code: string }]>([
      ['another merchant', OTHER_MERCHANT, { status: 403, code: 'OFFER_NOT_YOURS' }],
      ['the manager of another shop', OTHER_MANAGER, { status: 403, code: 'OFFER_NOT_YOURS' }],
      ['an administrator', ADMIN, { status: 403, code: 'FORBIDDEN' }],
      ['a customer', CONSUMER, { status: 403, code: 'FORBIDDEN' }],
    ])('%s may not create it in this shop', async (_label, who, expected) => {
      const res = await create(who, { publish: true });

      expect(refusal(res)).toEqual(expected);
      expect(await storedOffers()).toEqual([]);
    });
  });

  // ─── Publish Now of a draft: the same steps (`moveStatus`) ────────────────

  describe('a draft put on sale later (PATCH /offers/:id/status), through the same steps', () => {
    const publishDraft = async (id: string): Promise<Reply> => {
      const r = await send(OWNER, 'PATCH', `/offers/${id}/status`, { status: OfferStatus.ACTIVE });
      return r;
    };

    it('answers the offer as it is now: on sale', async () => {
      const draft = await create(OWNER);
      expect(draft.status).toBe(201);

      const res = await publishDraft(String(draft.data['id']));

      expect(res.status).toBe(200);
      expect(res.data['status']).toBe(OfferStatus.ACTIVE);
      expect(recordListing).toHaveBeenCalledTimes(1);
    });

    it('an offer cancelled between the checks and the write: refused, nothing follows', async () => {
      const draft = await create(OWNER);
      const id = String(draft.data['id']);
      const writer = offers as unknown as {
        writeWithEffects: (...args: never[]) => Promise<unknown>;
      };
      const writeWithEffects = writer.writeWithEffects.bind(offers);
      const spy = jest.spyOn(writer, 'writeWithEffects').mockImplementationOnce(async (...args) => {
        await offerModel.collection.updateOne({ _id: new Types.ObjectId(id) }, {
          $set: { status: OfferStatus.CANCELLED, isActive: false },
        } as never);
        const written = await writeWithEffects(...args);
        return written;
      });

      const res = await publishDraft(id).finally(() => spy.mockRestore());

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect((await onlyStored())['status']).toBe(OfferStatus.CANCELLED);
      // Nothing went on sale, so no listing streak and no discovery list is touched.
      expect(recordListing).not.toHaveBeenCalled();
      expect(invalidateNamespace).not.toHaveBeenCalled();
    });
  });

  // ─── A shop pause at the same moment ──────────────────────────────────────

  describe('a shop pause landing while the offer goes on sale', () => {
    it('a pause after every check and before the write: refused SHOP_PAUSED, nothing stored', async () => {
      const writer = offers as unknown as {
        writeWithEffects: (...args: never[]) => Promise<unknown>;
      };
      const writeWithEffects = writer.writeWithEffects.bind(offers);
      const spy = jest.spyOn(writer, 'writeWithEffects').mockImplementationOnce(async (...args) => {
        expect((await pauseShop(OWNER)).status).toBe(200);
        const written = await writeWithEffects(...args);
        return written;
      });

      const res = await create(OWNER, { publish: true }).finally(() => spy.mockRestore());

      expect(refusal(res)).toEqual({ status: 403, code: 'SHOP_PAUSED' });
      expect(await storedOffers()).toEqual([]);
      expect((await storedShop())['ordersPause']).toBeTruthy();
      expect(recordListing).not.toHaveBeenCalled();
    });

    it.each(Array.from({ length: 5 }, (_, round) => [round + 1]))(
      'round %i: never an offer on sale in the paused shop',
      async () => {
        const [paused, created] = await Promise.all([
          pauseShop(OWNER),
          create(OWNER, { publish: true }),
        ]);

        expect(paused.status).toBe(200);
        expect(
          await offerModel.countDocuments({ establishmentId: shop, status: OfferStatus.ACTIVE }),
        ).toBe(0);
        const docs = await storedOffers();
        if (created.status === 201) {
          // Published first: the pause took it off sale with the shop.
          expect(docs).toHaveLength(1);
          expect(docs[0]?.['status']).toBe(OfferStatus.PAUSED);
          expect((docs[0]?.['pause'] as Json | undefined)?.['scope']).toBe('shop');
        } else {
          expect(refusal(created)).toEqual({ status: 403, code: 'SHOP_PAUSED' });
          expect(docs).toEqual([]);
        }
      },
    );
  });
  // ─── What the offer holds (items) ─────────────────────────────────────────

  describe('items: what the offer holds, its categories set from them', () => {
    it('saves the items and sets the categories from them, each once, never "other"', async () => {
      const r = await create(OWNER, {
        items: [{ id: 'bakery' }, { id: 'other', name: '  Makroudh  ' }, { id: 'dessert' }],
        // Items decide: categories a client also sends do not override them.
        categories: ['pizza'],
      });

      expect(r.status).toBe(201);
      const stored = await onlyStored();
      expect(stored['items']).toEqual([
        { id: 'bakery' },
        { id: 'other', name: 'Makroudh' },
        { id: 'dessert' },
      ]);
      expect(stored['categories']).toEqual(['bakery', 'dessert']);
      expect(r.data['categories']).toEqual(['bakery', 'dessert']);
    });

    it('only "other" items and no categories sent: no category', async () => {
      expect((await create(OWNER, { items: [{ id: 'other', name: 'Bsissa' }] })).status).toBe(201);

      expect((await onlyStored())['categories']).toEqual([]);
    });

    it('only "other" items keep the categories sent: never an empty list over them', async () => {
      const r = await create(OWNER, {
        items: [{ id: 'other', name: 'Bsissa' }],
        categories: ['breakfast'],
      });

      expect(r.status).toBe(201);
      expect((await onlyStored())['categories']).toEqual(['breakfast']);
      expect(r.data['categories']).toEqual(['breakfast']);
    });

    it.each([
      ['the same category twice', [{ id: 'bakery' }, { id: 'bakery' }]],
      [
        'two "other" items with one name, trimmed, in any case',
        [
          { id: 'other', name: 'Makroudh' },
          { id: 'other', name: '  MAKROUDH ' },
        ],
      ],
    ])('refuses %s: 400 VALIDATION_FORMAT on items, storing nothing', async (_why, items) => {
      const r = await create(OWNER, { items });

      expect(r.status).toBe(400);
      expect(r.code).toBe('VALIDATION_FAILED');
      expect(r.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'items', code: 'VALIDATION_FORMAT' }),
        ]),
      );
      expect(await storedOffers()).toHaveLength(0);
    });

    it('an offer without items behaves as before: its categories as sent, no items stored', async () => {
      expect((await create(OWNER, { categories: ['bakery', 'breakfast'] })).status).toBe(201);

      const stored = await onlyStored();
      expect(stored['categories']).toEqual(['bakery', 'breakfast']);
      expect(stored).not.toHaveProperty('items');
    });

    it.each([
      ['an "other" item without a name', { items: [{ id: 'other' }] }],
      ['an "other" item with a one-letter name', { items: [{ id: 'other', name: ' x ' }] }],
      ['a category item with a name', { items: [{ id: 'bakery', name: 'Croissants' }] }],
      ['an item outside the list', { items: [{ id: 'croissant' }] }],
      ['no item at all', { items: [] }],
      [
        '21 items',
        { items: Array.from({ length: 21 }, (_, i) => ({ id: 'other', name: `Item ${i}` })) },
      ],
      ['a category outside the canonical list', { categories: ['viennoiserie'] }],
    ])('refuses %s with 400, storing nothing', async (_why, extra) => {
      const r = await create(OWNER, extra as Json);

      expect(r.status).toBe(400);
      expect(await storedOffers()).toHaveLength(0);
    });

    it('sent by the multipart form, as the web sends nested fields', async () => {
      caller = OWNER;
      const form = new FormData();
      for (const [key, value] of Object.entries(createBody())) {
        if (key === 'pricing') {
          for (const [pk, pv] of Object.entries(value as Json)) {
            form.append(`pricing[${pk}]`, String(pv));
          }
        } else if (key === 'pickupTimeSlots') {
          (value as Record<string, string>[]).forEach((slot, i) => {
            form.append(`pickupTimeSlots[${i}][startTime]`, String(slot['startTime']));
            form.append(`pickupTimeSlots[${i}][endTime]`, String(slot['endTime']));
          });
        } else {
          form.append(key, String(value));
        }
      }
      form.append('items[0][id]', 'sandwich');
      form.append('items[1][id]', 'other');
      form.append('items[1][name]', 'Fricassé');
      const res = await fetch(`${base}/offers`, { method: 'POST', body: form });

      expect((await replyOf(res, true)).status).toBe(201);
      const stored = await onlyStored();
      expect(stored['items']).toEqual([{ id: 'sandwich' }, { id: 'other', name: 'Fricassé' }]);
      expect(stored['categories']).toEqual(['sandwich']);
    });

    describe('changed later (PATCH /offers/:id), validated the same way', () => {
      const draftId = async (): Promise<string> => {
        const r = await create(OWNER, { items: [{ id: 'bakery' }] });
        expect(r.status).toBe(201);
        return String(r.data['id']);
      };

      it('new items set the categories again', async () => {
        const id = await draftId();

        const r = await send(OWNER, 'PATCH', `/offers/${id}`, {
          items: [{ id: 'pizza' }, { id: 'other', name: 'Mlewi' }],
        });

        expect(r.status).toBe(200);
        const stored = await onlyStored();
        expect(stored['items']).toEqual([{ id: 'pizza' }, { id: 'other', name: 'Mlewi' }]);
        expect(stored['categories']).toEqual(['pizza']);
      });

      it('items all "other" keep the categories: the ones sent, otherwise the stored ones', async () => {
        const id = await draftId();

        const sent = await send(OWNER, 'PATCH', `/offers/${id}`, {
          items: [{ id: 'other', name: 'Mlewi' }],
          categories: ['breakfast'],
        });
        expect(sent.status).toBe(200);
        expect((await onlyStored())['categories']).toEqual(['breakfast']);

        const none = await send(OWNER, 'PATCH', `/offers/${id}`, {
          items: [{ id: 'other', name: 'Bsissa' }],
        });
        expect(none.status).toBe(200);
        const stored = await onlyStored();
        expect(stored['items']).toEqual([{ id: 'other', name: 'Bsissa' }]);
        expect(stored['categories']).toEqual(['breakfast']);
      });

      it('categories sent alone still follow the stored items', async () => {
        const id = await draftId();

        const r = await send(OWNER, 'PATCH', `/offers/${id}`, { categories: ['pizza'] });

        expect(r.status).toBe(200);
        const stored = await onlyStored();
        expect(stored['items']).toEqual([{ id: 'bakery' }]);
        expect(stored['categories']).toEqual(['bakery']);
      });

      it('categories sent alone are kept when the stored items are all "other"', async () => {
        const made = await create(OWNER, {
          items: [{ id: 'other', name: 'Bsissa' }],
          categories: ['breakfast'],
        });
        const id = String(made.data['id']);

        const r = await send(OWNER, 'PATCH', `/offers/${id}`, { categories: ['dessert'] });

        expect(r.status).toBe(200);
        expect((await onlyStored())['categories']).toEqual(['dessert']);
      });

      it('a change naming neither items nor categories leaves the stored categories as they are', async () => {
        const id = await draftId();
        // Categories that do not follow the items, as an offer saved before the rule holds them.
        await offerModel.collection.updateOne(
          { _id: new Types.ObjectId(id) },
          { $set: { categories: ['dessert'] } },
        );

        const r = await send(OWNER, 'PATCH', `/offers/${id}`, { title: 'Panier du matin' });

        expect(r.status).toBe(200);
        const stored = await onlyStored();
        expect(stored['title']).toBe('Panier du matin');
        expect(stored['categories']).toEqual(['dessert']);
      });

      it.each([
        ['an "other" item without a name', { items: [{ id: 'other' }] }],
        ['a category outside the canonical list', { categories: ['viennoiserie'] }],
        ['the same item twice', { items: [{ id: 'pizza' }, { id: 'pizza' }] }],
      ])('refuses %s with 400 and changes nothing', async (_why, body) => {
        const id = await draftId();

        expect((await send(OWNER, 'PATCH', `/offers/${id}`, body as Json)).status).toBe(400);

        const stored = await onlyStored();
        expect(stored['items']).toEqual([{ id: 'bakery' }]);
        expect(stored['categories']).toEqual(['bakery']);
      });
    });
  });
});
