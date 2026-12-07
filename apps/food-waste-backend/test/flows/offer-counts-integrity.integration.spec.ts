/**
 * An offer's counts (`totalQuantity`, `reservedQuantity`, `soldQuantity`)
 * describe one availability window, and every write that moves the offer
 * keeps them true, over real HTTP against a real MongoDB.
 *
 * What was wrong:
 * - `PATCH /offers/:id/reactivate` set `reservedQuantity: 0` while orders
 *   still held reservations (a SOLD_OUT offer in its window, an EXPIRED one in
 *   the 30-minute grace period). When those orders ended, the count went
 *   negative and the offer showed more bags than it had. Its write had no
 *   guard, so a concurrent change was overwritten.
 * - `POST /admin/offers/:id/restore` put a deleted offer back to DRAFT with
 *   its old counts and window, outside the status machine: from DRAFT its
 *   window moves, so a cancelled offer went back on sale with its old counts.
 * - `PATCH /offers/:id` with `status: active` published without
 *   `publishedAt` and without the listing streak, unlike
 *   `PATCH /offers/:id/status`.
 * - `PATCH /offers/:id` could set `totalQuantity` below the bags already
 *   reserved or sold, unchecked and unguarded against a concurrent reservation.
 * - The expiry job never ended a SOLD_OUT offer, even one a merchant marked
 *   sold out with bags left unsold, so it was counted as a sell-out forever.
 * - `DELETE /offers/:id`, the admin bulk delete and `PATCH /offers/:id/disable`
 *   checked for reservations, then wrote unguarded: a customer reserving in
 *   between kept an order on a deleted or hidden offer.
 * - `PATCH /offers/:id` with a new `totalQuantity` left the status as it was:
 *   a SOLD_OUT offer given more bags stayed SOLD_OUT, an ACTIVE one cut to
 *   what was already committed stayed ACTIVE with nothing left.
 * - `PATCH /offers/:id/reactivate` judged the stored status, so an ACTIVE
 *   offer whose window had passed was refused until the expiry job ran.
 * - Publishing (undoing a cancel, publishing a hidden draft) left
 *   `isActive: false`: on sale, but invisible and impossible to reserve.
 * - A location manager's publication counted for the manager's own streak,
 *   not for the merchant who owns the shop, and the manager's dashboard read
 *   the manager's streak.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import {
  BULK_OFFER_REFUSAL_CODES,
  ENDED_ORDER_STATUSES,
  FULFILLED_ORDER_STATUSES,
  OPEN_ORDER_STATUSES,
  OrderStatus,
  UserRole,
  UserStatus,
} from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Schema, Types } from 'mongoose';

import { requireMongoTestUri } from '../helpers/mongo-test-uri';
import { ProSubscriptionGuard } from '../../src/common/guards/pro-subscription.guard';
import { OfferManagementController } from '../../src/admin/controllers/offer-management.controller';
import { AdminAuditService } from '../../src/admin/services/admin-audit.service';
import { OfferManagementService } from '../../src/admin/services/offer-management.service';
import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../src/common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../src/common/interceptors/transFormInterceptor';
import type { CronLockService } from '../../src/common/services/cron-lock.service';
import { SupabaseStorageService } from '../../src/common/services/supabase-storage.service';
import { EstablishmentsService } from '../../src/establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
} from '../../src/establishments/schemas/establishment.schema';
import { releaseReservation } from '../../src/orders/utils/offer-inventory.util';
import { SustainabilityController } from '../../src/sustainability/controllers/sustainability.controller';
import { FundLedgerService } from '../../src/sustainability/services/fund-ledger.service';
import { PdfReportService } from '../../src/sustainability/services/pdf-report.service';
import { StreakService } from '../../src/sustainability/services/streak.service';
import { SustainabilityService } from '../../src/sustainability/services/sustainability.service';
import type { UserDocument } from '../../src/users/schemas/user.schema';
import { OffersController } from '../../src/offers/offers.controller';
import { OffersService } from '../../src/offers/offers.service';
import {
  Offer,
  OfferSchema,
  OfferStatus,
  type OfferDocument,
} from '../../src/offers/schemas/offer.schema';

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
}

const HOUR_MS = 60 * 60 * 1000;
const OK: Reply = { status: 200, code: undefined };
const HAS_RESERVATIONS: Reply = { status: 400, code: 'OFFER_HAS_RESERVATIONS' };
const CANNOT_REACTIVATE: Reply = { status: 400, code: 'OFFER_CANNOT_REACTIVATE' };
const BELOW_COMMITTED: Reply = { status: 400, code: 'OFFER_QUANTITY_BELOW_COMMITTED' };
const CANCELLED: Reply = { status: 400, code: 'OFFER_CANCELLED' };
const CHANGED: Reply = { status: 409, code: 'OFFER_CHANGED' };
const WINDOW_PASSED: Reply = { status: 400, code: 'OFFER_WINDOW_PASSED' };

describe('Offer counts stay true through every write (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let userModel: Model<UserDocument>;
  let service: OffersService;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  const invalidateNamespace = jest.fn().mockResolvedValue(undefined);
  const createAuditLog = jest.fn().mockResolvedValue(undefined);

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const manager = new Types.ObjectId();
  const establishmentA = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offer_counts_integrity_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    userModel = connection.model(
      'User',
      new Schema({}, { strict: false, collection: 'users' }),
    ) as unknown as Model<UserDocument>;
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    // The real streak service, so publishing is proven by the stored streak.
    const streakService = new StreakService(userModel, {} as CronLockService);
    // The real owner lookup a location manager's streak is read through.
    const fundLedgerService = Object.create(FundLedgerService.prototype) as FundLedgerService;
    Object.assign(fundLedgerService, { establishmentModel });

    service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel,
      establishmentsService,
      cacheService: { invalidateNamespace },
      streakService,
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [OffersController, OfferManagementController, SustainabilityController],
      providers: [
        { provide: OffersService, useValue: service },
        { provide: StreakService, useValue: streakService },
        { provide: FundLedgerService, useValue: fundLedgerService },
        { provide: SustainabilityService, useValue: {} },
        { provide: PdfReportService, useValue: {} },
        { provide: SupabaseStorageService, useValue: { uploadFiles: jest.fn() } },
        OfferManagementService,
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: AdminAuditService, useValue: { createAuditLog } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      // Gates paid features, not under test here; RolesGuard stays real.
      .overrideGuard(ProSubscriptionGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();

    await establishmentModel.collection.insertOne({
      _id: establishmentA,
      ownerId: owner,
      name: 'Boulangerie A',
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      subscriptionStatus: 'paid',
      subscriptionExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      address: {
        street: '1 Rue de Marseille',
        city: 'Tunis',
        postalCode: '1000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
    } as never);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    invalidateNamespace.mockClear();
    createAuditLog.mockClear();
    await offerModel.collection.deleteMany({});
    await userModel.collection.deleteMany({});
    await userModel.collection.insertMany([
      {
        _id: owner,
        role: 'merchant',
        status: UserStatus.ACTIVE,
        firstName: 'Amel',
        lastName: 'Owner',
      },
      { _id: manager, role: 'location_manager', firstName: 'Mehdi', lastName: 'Manager' },
    ] as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const ADMIN: Caller = { userId: new Types.ObjectId().toHexString(), role: UserRole.ADMIN };
  const OWNER: Caller = { userId: owner.toHexString(), role: UserRole.MERCHANT };
  const MANAGER: Caller = {
    userId: manager.toHexString(),
    role: UserRole.LOCATION_MANAGER,
    assignedEstablishmentId: establishmentA.toHexString(),
  };

  /** An offer of establishment A in `status`, its window open unless `extra` says otherwise. */
  async function put(status: OfferStatus, extra: Json = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    const now = Date.now();
    await offerModel.collection.insertOne({
      _id,
      title: 'Panier du jour',
      description: 'Invendus du jour.',
      merchantId: owner,
      establishmentId: establishmentA,
      type: 'surprise_bag',
      status,
      isActive: true,
      isDeleted: false,
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 5,
      soldQuantity: 0,
      reservedQuantity: 0,
      images: ['https://img.test/old.jpg'],
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 0 }],
      availableFrom: new Date(now - HOUR_MS),
      availableUntil: new Date(now + 4 * HOUR_MS),
      ...extra,
    } as never);
    return _id;
  }

  /** The stored offer without its write timestamp. */
  async function stored(id: Types.ObjectId): Promise<Json> {
    const doc = (await offerModel.collection.findOne({ _id: id } as never)) as unknown as Json;
    const { updatedAt: _u, ...rest } = doc;
    return rest;
  }

  /** The reply's status and code, and its `data` for the few cases that read it. */
  async function call(
    who: Caller,
    method: 'PATCH' | 'POST' | 'DELETE' | 'GET',
    path: string,
    body?: Json,
  ): Promise<Reply & { data: unknown }> {
    caller = who;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const json = (await res.json().catch(() => ({}))) as Json;
    return { status: res.status, code: json['code'], data: json['data'] };
  }

  async function send(
    who: Caller,
    method: 'PATCH' | 'POST' | 'DELETE',
    path: string,
    body?: Json,
  ): Promise<Reply> {
    const { status, code } = await call(who, method, path, body);
    return { status, code };
  }

  const inHours = (hours: number): string => new Date(Date.now() + hours * HOUR_MS).toISOString();

  const reactivateBody = (): Json => ({
    availableFrom: inHours(0),
    availableUntil: inHours(5),
    pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5 }],
    totalQuantity: 5,
  });

  async function reactivate(who: Caller, id: Types.ObjectId): Promise<Reply> {
    const reply = await send(
      who,
      'PATCH',
      `/offers/${id.toHexString()}/reactivate`,
      reactivateBody(),
    );
    return reply;
  }

  /** An order's reservation ending without a sale (cancelled, expired), as orders end it. */
  async function releaseOrder(id: Types.ObjectId, quantity: number): Promise<void> {
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => {
        await releaseReservation(offerModel, [{ offerId: id, quantity }], session);
      });
    } finally {
      await session.endSession();
    }
  }

  /**
   * Runs `between` after the route has read the offer and decided, and before
   * it writes: the moment a concurrent request lands in production.
   */
  function interleave(between: () => Promise<unknown>): void {
    const target = service as unknown as {
      assertMayManage: (...args: unknown[]) => Promise<void>;
    };
    const original = target.assertMayManage.bind(service);
    jest.spyOn(target, 'assertMayManage').mockImplementationOnce(async (...args) => {
      await original(...args);
      await between();
    });
  }

  const todayTunis = (): string =>
    new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Tunis' });

  /** The day `who`'s listing streak last counted, once the after-response write lands. */
  async function listedOn(who: Types.ObjectId): Promise<unknown> {
    for (let i = 0; i < 40; i++) {
      const user = (await userModel.collection.findOne({ _id: who } as never)) as Json | null;
      if (user?.['lastListedDate']) {
        return user['lastListedDate'];
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return null;
  }

  // ── 1. Reactivation never resets live reservations ──────────────────────

  describe('reactivation while customers hold reservations', () => {
    const cases: Array<[string, OfferStatus, Json]> = [
      [
        'a SOLD_OUT offer in its window',
        OfferStatus.SOLD_OUT,
        { soldQuantity: 3, reservedQuantity: 2 },
      ],
      [
        'an EXPIRED offer inside the order grace period',
        OfferStatus.EXPIRED,
        {
          soldQuantity: 2,
          reservedQuantity: 1,
          availableFrom: new Date(Date.now() - 3 * HOUR_MS),
          availableUntil: new Date(Date.now() - 10 * 60 * 1000),
        },
      ],
      [
        'a CANCELLED offer an administrator cancelled with reservations',
        OfferStatus.CANCELLED,
        {
          soldQuantity: 1,
          reservedQuantity: 1,
        },
      ],
    ];

    it.each(cases)(
      '%s is refused, for the owner and an administrator',
      async (_what, status, extra) => {
        for (const who of [OWNER, ADMIN]) {
          const id = await put(status, extra);
          const before = await stored(id);

          const r = await reactivate(who, id);

          expect({ who: who.role, ...r }).toEqual({ who: who.role, ...HAS_RESERVATIONS });
          expect(await stored(id)).toEqual(before);
        }
      },
    );

    it('the orders then end without driving the reserved count below zero', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { soldQuantity: 3, reservedQuantity: 2 });
      await reactivate(OWNER, id);

      await releaseOrder(id, 2);

      const after = await stored(id);
      expect({ reserved: after['reservedQuantity'], sold: after['soldQuantity'] }).toEqual({
        reserved: 0,
        sold: 3,
      });
    });

    it('once the reservations are over, the offer reactivates with fresh counts', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { soldQuantity: 3, reservedQuantity: 2 });
      await releaseOrder(id, 2);
      // The release reopened it (stock is back); end the window as the job would.
      await offerModel.collection.updateOne(
        { _id: id } as never,
        {
          $set: {
            status: OfferStatus.EXPIRED,
            availableUntil: new Date(Date.now() - 60_000),
          },
        } as never,
      );

      const r = await reactivate(OWNER, id);

      expect(r).toEqual(OK);
      const after = await stored(id);
      expect({
        status: after['status'],
        reserved: after['reservedQuantity'],
        sold: after['soldQuantity'],
      }).toEqual({ status: OfferStatus.ACTIVE, reserved: 0, sold: 0 });
    });

    it('a second reactivation judged before the first landed does not wipe a new reservation', async () => {
      const id = await put(OfferStatus.CANCELLED, { soldQuantity: 2 });
      interleave(async () => {
        await service.reactivateOffer(
          id.toHexString(),
          reactivateBody() as never,
          OWNER.userId,
          OWNER.role,
        );
        await service.reserveQuantity(id.toHexString(), 1);
      });

      const r = await reactivate(OWNER, id);

      expect(r).toEqual(CANNOT_REACTIVATE);
      const after = await stored(id);
      expect({ status: after['status'], reserved: after['reservedQuantity'] }).toEqual({
        status: OfferStatus.ACTIVE,
        reserved: 1,
      });
    });

    it('nor a sale already made in the window the first one opened', async () => {
      const id = await put(OfferStatus.CANCELLED, { soldQuantity: 2 });
      interleave(async () => {
        await service.reactivateOffer(
          id.toHexString(),
          reactivateBody() as never,
          OWNER.userId,
          OWNER.role,
        );
        await service.reserveQuantity(id.toHexString(), 1);
        await service.confirmSale(id.toHexString(), 1);
      });

      const r = await reactivate(OWNER, id);

      expect(r).toEqual(CANNOT_REACTIVATE);
      const after = await stored(id);
      expect({ reserved: after['reservedQuantity'], sold: after['soldQuantity'] }).toEqual({
        reserved: 0,
        sold: 1,
      });
    });
  });

  // ── 2. Admin restore goes through the status machine ────────────────────

  describe('restoring a deleted offer', () => {
    async function deleted(extra: Json = {}): Promise<Types.ObjectId> {
      const id = await put(OfferStatus.CANCELLED, {
        isDeleted: true,
        isActive: false,
        deletedAt: new Date(),
        deletedBy: owner.toHexString(),
        deletionReason: 'Merchant deletion',
        soldQuantity: 3,
        pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 3 }],
        ...extra,
      });
      return id;
    }

    it('undeletes it as the cancelled offer it was, counts untouched', async () => {
      const id = await deleted();

      const r = await send(ADMIN, 'POST', `/admin/offers/${id.toHexString()}/restore`);

      expect(r).toEqual(OK);
      const after = await stored(id);
      expect({
        isDeleted: after['isDeleted'],
        status: after['status'],
        sold: after['soldQuantity'],
        deletedAt: after['deletedAt'],
      }).toEqual({
        isDeleted: false,
        status: OfferStatus.CANCELLED,
        sold: 3,
        deletedAt: undefined,
      });
      expect(createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          previousValue: { isDeleted: 'true', status: OfferStatus.CANCELLED },
          newValue: { isDeleted: 'false', status: OfferStatus.CANCELLED },
        }),
      );
    });

    it('cannot then go back on sale with new dates and its old counts', async () => {
      const id = await deleted();
      await send(ADMIN, 'POST', `/admin/offers/${id.toHexString()}/restore`);
      const before = await stored(id);

      const moved = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}`, {
        availableUntil: inHours(8),
      });
      const published = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}`, {
        status: OfferStatus.ACTIVE,
        availableUntil: inHours(8),
      });

      expect({ moved, published }).toEqual({ moved: CANCELLED, published: CANCELLED });
      expect(await stored(id)).toEqual(before);
    });

    it('goes back on sale through reactivation, which resets the counts', async () => {
      const id = await deleted();
      await send(ADMIN, 'POST', `/admin/offers/${id.toHexString()}/restore`);

      const r = await reactivate(OWNER, id);

      expect(r).toEqual(OK);
      const after = await stored(id);
      expect({
        status: after['status'],
        sold: after['soldQuantity'],
        slotOrders: (after['pickupTimeSlots'] as Array<{ currentOrders: number }>)[0]
          ?.currentOrders,
      }).toEqual({ status: OfferStatus.ACTIVE, sold: 0, slotOrders: 0 });
    });

    it('a second restore answers that the deleted offer is gone, and audits nothing', async () => {
      const id = await deleted();
      await send(ADMIN, 'POST', `/admin/offers/${id.toHexString()}/restore`);
      createAuditLog.mockClear();

      const r = await send(ADMIN, 'POST', `/admin/offers/${id.toHexString()}/restore`);

      expect(r).toEqual({ status: 404, code: 'DELETED_OFFER_NOT_FOUND' });
      expect(createAuditLog).not.toHaveBeenCalled();
    });

    /** Runs `meanwhile` after the restore has read the deleted offer, before it writes. */
    function afterRestoreReads(meanwhile: () => Promise<unknown>): void {
      const findOne = offerModel.findOne.bind(offerModel);
      jest.spyOn(offerModel, 'findOne').mockImplementationOnce(((...args: unknown[]) => {
        const query = (findOne as (...a: unknown[]) => { exec: () => Promise<unknown> })(...args);
        const exec = query.exec.bind(query);
        query.exec = async () => {
          const read = await exec();
          await meanwhile();
          return read;
        };
        return query;
      }) as never);
    }

    it.each([
      ['another administrator restored it', { isDeleted: false }, OfferStatus.CANCELLED],
      [
        'another administrator restored it and the merchant reactivated it',
        { isDeleted: false, isActive: true, status: OfferStatus.ACTIVE, soldQuantity: 0 },
        OfferStatus.ACTIVE,
      ],
    ] as const)(
      'a late restore writes nothing and audits nothing: %s',
      async (_what, meanwhile, status) => {
        const id = await deleted();
        afterRestoreReads(async () => {
          await offerModel.collection.updateOne({ _id: id } as never, { $set: meanwhile } as never);
        });
        const before = { ...(await stored(id)), ...meanwhile };

        const r = await send(ADMIN, 'POST', `/admin/offers/${id.toHexString()}/restore`);

        expect(r).toEqual({ status: 404, code: 'DELETED_OFFER_NOT_FOUND' });
        const after = await stored(id);
        expect(after).toEqual(before);
        expect(after['status']).toBe(status);
        expect(createAuditLog).not.toHaveBeenCalled();
      },
    );

    /*
     * Deletion leaves an offer CANCELLED, but an offer deleted before that
     * rule, or by another writer, is stored in another status. It comes back
     * as a draft when its row allows a draft, otherwise as it was: an offer
     * that is over (its window passed) does not become a draft, whose window
     * moves.
     */
    const windowPassed: Json = {
      availableFrom: new Date(Date.now() - 5 * HOUR_MS),
      availableUntil: new Date(Date.now() - 60_000),
    };
    it.each([
      ['a draft', OfferStatus.DRAFT, {}, OfferStatus.DRAFT],
      ['an active offer in its window', OfferStatus.ACTIVE, {}, OfferStatus.DRAFT],
      ['a sold-out offer in its window', OfferStatus.SOLD_OUT, {}, OfferStatus.DRAFT],
      ['an active offer past its window', OfferStatus.ACTIVE, windowPassed, OfferStatus.ACTIVE],
      [
        'a sold-out offer past its window',
        OfferStatus.SOLD_OUT,
        windowPassed,
        OfferStatus.SOLD_OUT,
      ],
      ['an expired offer', OfferStatus.EXPIRED, windowPassed, OfferStatus.EXPIRED],
      // A restore keeps a suspension: still under moderation, lifted only by
      // an administrator's reactivation, never by coming back as a draft.
      ['a suspended offer in its window', OfferStatus.SUSPENDED, {}, OfferStatus.SUSPENDED],
      [
        'a suspended offer past its window',
        OfferStatus.SUSPENDED,
        windowPassed,
        OfferStatus.SUSPENDED,
      ],
    ] as const)(
      'deleted as %s: comes back in the status its row allows',
      async (_what, status, extra, restoredAs) => {
        const id = await deleted({ status, ...extra });

        const r = await send(ADMIN, 'POST', `/admin/offers/${id.toHexString()}/restore`);

        expect(r).toEqual(OK);
        const after = await stored(id);
        expect({ isDeleted: after['isDeleted'], status: after['status'] }).toEqual({
          isDeleted: false,
          status: restoredAs,
        });
        expect(createAuditLog).toHaveBeenCalledWith(
          expect.objectContaining({
            previousValue: { isDeleted: 'true', status },
            newValue: { isDeleted: 'false', status: restoredAs },
          }),
        );
      },
    );

    it('a status changed between the read and the write, still deleted: 409, nothing written', async () => {
      const id = await deleted({ status: OfferStatus.ACTIVE });
      afterRestoreReads(async () => {
        await offerModel.collection.updateOne(
          { _id: id } as never,
          { $set: { status: OfferStatus.EXPIRED } } as never,
        );
      });
      const before = { ...(await stored(id)), status: OfferStatus.EXPIRED };

      const r = await send(ADMIN, 'POST', `/admin/offers/${id.toHexString()}/restore`);

      expect(r).toEqual(CHANGED);
      expect(await stored(id)).toEqual(before);
      expect(createAuditLog).not.toHaveBeenCalled();
    });
  });

  // ── 3. One code path for publishing ──────────────────────────────────────

  describe('publishing', () => {
    const ROUTES = [
      ['PATCH /offers/:id/status', '/status'],
      ['PATCH /offers/:id', ''],
    ] as const;

    /** The listing streak is recorded after the response (not awaited): wait for it. */
    async function streakDay(): Promise<unknown> {
      for (let i = 0; i < 40; i++) {
        const user = (await userModel.collection.findOne({ _id: owner } as never)) as Json | null;
        if (user?.['lastListedDate']) {
          return user['lastListedDate'];
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      return null;
    }

    it.each(ROUTES)(
      '%s: a draft put on sale by its merchant is stamped and counts for the streak',
      async (_r, suffix) => {
        const id = await put(OfferStatus.DRAFT);
        const before = Date.now();

        const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}${suffix}`, {
          status: OfferStatus.ACTIVE,
        });

        expect(r).toEqual(OK);
        const after = await stored(id);
        expect(after['status']).toBe(OfferStatus.ACTIVE);
        expect((after['publishedAt'] as Date | undefined)?.getTime()).toBeGreaterThanOrEqual(
          before - 1000,
        );
        expect(await streakDay()).toBe(todayTunis());
        expect(invalidateNamespace).toHaveBeenCalledWith('offers:featured:');
      },
    );

    it.each(ROUTES)(
      '%s: an administrator publishing stamps it but records no merchant streak',
      async (_r, suffix) => {
        const id = await put(OfferStatus.DRAFT);
        // The administrator has an account too: no streak is recorded on it either.
        const adminId = new Types.ObjectId(ADMIN.userId);
        await userModel.collection.insertOne({ _id: adminId, role: 'admin' } as never);

        const r = await send(ADMIN, 'PATCH', `/offers/${id.toHexString()}${suffix}`, {
          status: OfferStatus.ACTIVE,
        });

        expect(r).toEqual(OK);
        expect((await stored(id))['publishedAt']).toBeInstanceOf(Date);
        await new Promise(resolve => setTimeout(resolve, 100));
        const users = (await userModel.collection
          .find({ _id: { $in: [owner, adminId] } } as never)
          .toArray()) as unknown as Json[];
        expect(users.map(u => u['lastListedDate'])).toEqual([undefined, undefined]);
      },
    );

    it.each(ROUTES)(
      '%s: sending active to an offer already on sale is not a new publication',
      async (_r, suffix) => {
        const publishedAt = new Date(Date.now() - 2 * HOUR_MS);
        const id = await put(OfferStatus.ACTIVE, { publishedAt });

        const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}${suffix}`, {
          status: OfferStatus.ACTIVE,
        });

        expect(r).toEqual(OK);
        expect((await stored(id))['publishedAt']).toEqual(publishedAt);
        await new Promise(resolve => setTimeout(resolve, 100));
        const user = (await userModel.collection.findOne({ _id: owner } as never)) as Json;
        expect(user['lastListedDate']).toBeUndefined();
      },
    );
  });

  // ── 4. The quantity never drops below what is committed ─────────────────

  describe('totalQuantity below the bags already reserved or sold', () => {
    // A slot that fits any quantity, so only the counts decide.
    const ONE_SLOT: Json = {
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 1, currentOrders: 0 }],
    };

    it('the owner cannot set it below the bags sold', async () => {
      const id = await put(OfferStatus.ACTIVE, { ...ONE_SLOT, soldQuantity: 3 });
      const before = await stored(id);

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}`, { totalQuantity: 2 });

      expect(r).toEqual(BELOW_COMMITTED);
      expect(await stored(id)).toEqual(before);
    });

    it('an administrator cannot set it below reserved + sold', async () => {
      const id = await put(OfferStatus.ACTIVE, {
        ...ONE_SLOT,
        soldQuantity: 2,
        reservedQuantity: 2,
      });
      const before = await stored(id);

      const r = await send(ADMIN, 'PATCH', `/offers/${id.toHexString()}`, { totalQuantity: 3 });

      expect(r).toEqual(BELOW_COMMITTED);
      expect(await stored(id)).toEqual(before);
    });

    it('exactly reserved + sold is allowed', async () => {
      const id = await put(OfferStatus.ACTIVE, {
        ...ONE_SLOT,
        soldQuantity: 2,
        reservedQuantity: 2,
      });

      const r = await send(ADMIN, 'PATCH', `/offers/${id.toHexString()}`, { totalQuantity: 4 });

      expect(r).toEqual(OK);
      expect((await stored(id))['totalQuantity']).toBe(4);
    });

    it('a customer reserving between the check and the write stops it', async () => {
      const id = await put(OfferStatus.ACTIVE, { ...ONE_SLOT, soldQuantity: 2 });
      interleave(async () => {
        await service.reserveQuantity(id.toHexString(), 2);
      });

      const r = await send(ADMIN, 'PATCH', `/offers/${id.toHexString()}`, { totalQuantity: 3 });

      expect(r).toEqual(BELOW_COMMITTED);
      const after = await stored(id);
      expect({ total: after['totalQuantity'], reserved: after['reservedQuantity'] }).toEqual({
        total: 5,
        reserved: 2,
      });
    });
  });

  // ── 5. The expiry job ends a sold-out offer that left bags unsold ───────

  describe('the expiry job and SOLD_OUT offers', () => {
    const passed: Json = {
      availableFrom: new Date(Date.now() - 5 * HOUR_MS),
      availableUntil: new Date(Date.now() - 60_000),
    };

    const statusAfterJob = async (id: Types.ObjectId): Promise<Json> => {
      await service.updateExpiredOffers();
      const after = await stored(id);
      return { status: after['status'], expired: after['expiredAt'] instanceof Date };
    };

    it('marked sold out by the merchant with bags left: EXPIRED once the window passes', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { ...passed, soldQuantity: 2 });
      expect(await statusAfterJob(id)).toEqual({ status: OfferStatus.EXPIRED, expired: true });
    });

    it('every bag sold: stays SOLD_OUT, the outcome sell-out analytics count', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { ...passed, soldQuantity: 5 });
      expect(await statusAfterJob(id)).toEqual({ status: OfferStatus.SOLD_OUT, expired: false });
    });

    it('every bag sold or awaiting pickup: stays SOLD_OUT until a reservation ends unsold', async () => {
      const id = await put(OfferStatus.SOLD_OUT, {
        ...passed,
        soldQuantity: 3,
        reservedQuantity: 2,
      });
      expect(await statusAfterJob(id)).toEqual({ status: OfferStatus.SOLD_OUT, expired: false });

      await releaseOrder(id, 1);

      expect(await statusAfterJob(id)).toEqual({ status: OfferStatus.EXPIRED, expired: true });
    });

    it('sold out with bags left, window still open: untouched', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { soldQuantity: 2 });
      expect(await statusAfterJob(id)).toEqual({ status: OfferStatus.SOLD_OUT, expired: false });
    });

    it('an ACTIVE offer past its window: EXPIRED, as before', async () => {
      const id = await put(OfferStatus.ACTIVE, passed);
      expect(await statusAfterJob(id)).toEqual({ status: OfferStatus.EXPIRED, expired: true });
    });

    it.each([OfferStatus.DRAFT, OfferStatus.CANCELLED, OfferStatus.SUSPENDED])(
      '%s past its window: untouched',
      async status => {
        const id = await put(status, { ...passed, soldQuantity: 2 });
        expect(await statusAfterJob(id)).toEqual({ status, expired: false });
      },
    );
  });

  // ── 6. Deleting or hiding: the reservation check is in the write ────────

  /**
   * Runs `meanwhile` just before the first offer write the route sends, after
   * whatever it read and decided: where a concurrent reservation lands in
   * production. Unlike `interleave`, it also reaches a route that decides
   * without `assertMayManage` (the admin bulk action).
   */
  function beforeFirstOfferWrite(meanwhile: () => Promise<unknown>): void {
    let fired = false;
    for (const method of ['updateMany', 'findOneAndUpdate'] as const) {
      const original = (offerModel[method] as (...a: unknown[]) => unknown).bind(offerModel);
      jest.spyOn(offerModel, method).mockImplementation(((...args: unknown[]) => {
        const query = original(...args) as { exec: () => Promise<unknown> };
        if (fired) {
          return query;
        }
        fired = true;
        const exec = query.exec.bind(query);
        query.exec = async () => {
          await meanwhile();
          const result = await exec();
          return result;
        };
        return query;
      }) as never);
    }
  }

  const reserveOne = (id: Types.ObjectId) => async (): Promise<void> => {
    await service.reserveQuantity(id.toHexString(), 1);
  };

  describe('deleting or hiding an offer a customer just reserved', () => {
    it.each([
      ['the owner', OWNER],
      ['the manager', MANAGER],
      ['an administrator', ADMIN],
    ] as const)(
      'DELETE /offers/:id is refused for %s, the offer stays on sale',
      async (_w, who) => {
        const id = await put(OfferStatus.ACTIVE);
        interleave(reserveOne(id));

        const r = await send(who, 'DELETE', `/offers/${id.toHexString()}`);

        expect(r).toEqual(HAS_RESERVATIONS);
        const after = await stored(id);
        expect({
          isDeleted: after['isDeleted'],
          status: after['status'],
          isActive: after['isActive'],
          reserved: after['reservedQuantity'],
        }).toEqual({ isDeleted: false, status: OfferStatus.ACTIVE, isActive: true, reserved: 1 });
      },
    );

    it('DELETE /offers/:id with no reservation still deletes', async () => {
      const id = await put(OfferStatus.ACTIVE);

      const r = await send(OWNER, 'DELETE', `/offers/${id.toHexString()}`);

      expect(r).toEqual(OK);
      const after = await stored(id);
      expect({ isDeleted: after['isDeleted'], status: after['status'] }).toEqual({
        isDeleted: true,
        status: OfferStatus.CANCELLED,
      });
    });

    it('PATCH /offers/:id/disable is refused, the offer stays visible', async () => {
      for (const who of [OWNER, MANAGER, ADMIN]) {
        const id = await put(OfferStatus.ACTIVE);
        interleave(reserveOne(id));

        const r = await send(who, 'PATCH', `/offers/${id.toHexString()}/disable`);

        expect({ who: who.role, ...r }).toEqual({ who: who.role, ...HAS_RESERVATIONS });
        const after = await stored(id);
        expect({ isActive: after['isActive'], reserved: after['reservedQuantity'] }).toEqual({
          isActive: true,
          reserved: 1,
        });
      }
    });

    // The featured and urgent lists hold only visible offers (`isActive: true`)
    // and are cached for up to 120 s: without the purge, a hidden offer stays
    // listed and a shown one stays missing until the cache expires.
    it.each([
      ['disable', {}],
      ['enable', { isActive: false }],
    ] as const)(
      'PATCH /offers/:id/%s purges the featured and urgent lists, for every writer',
      async (action, start) => {
        for (const who of [OWNER, MANAGER, ADMIN]) {
          const id = await put(OfferStatus.ACTIVE, start);
          invalidateNamespace.mockClear();

          const r = await send(who, 'PATCH', `/offers/${id.toHexString()}/${action}`);

          expect({ who: who.role, ...r }).toEqual({ who: who.role, ...OK });
          expect({ who: who.role, purged: purged() }).toEqual({
            who: who.role,
            purged: ['offers:featured:', 'offers:urgent:'],
          });
        }
      },
    );

    it('a toggle that writes nothing purges nothing', async () => {
      const id = await put(OfferStatus.ACTIVE, { reservedQuantity: 1 });
      invalidateNamespace.mockClear();

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}/disable`);

      expect(r).toEqual(HAS_RESERVATIONS);
      expect(purged()).toEqual([]);
    });

    it('a toggle judged on a status that changed meanwhile writes nothing', async () => {
      const id = await put(OfferStatus.ACTIVE);
      interleave(async () => {
        await offerModel.collection.updateOne(
          { _id: id } as never,
          { $set: { status: OfferStatus.CANCELLED } } as never,
        );
      });

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}/disable`);

      expect(r).toEqual({ status: 400, code: 'OFFER_CANNOT_TOGGLE' });
      expect((await stored(id))['isActive']).toBe(true);
    });

    it('a toggle that another one already made answers that nothing changed', async () => {
      const id = await put(OfferStatus.ACTIVE, { isActive: false });
      interleave(async () => {
        await offerModel.collection.updateOne(
          { _id: id } as never,
          { $set: { isActive: true } } as never,
        );
      });

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}/enable`);

      expect(r).toEqual({ status: 400, code: 'OFFER_STATE_UNCHANGED' });
      expect((await stored(id))['isActive']).toBe(true);
    });

    async function bulk(
      action: 'delete' | 'disable',
      ids: Types.ObjectId[],
    ): Promise<Reply & { data: unknown }> {
      const reply = await call(ADMIN, 'POST', '/admin/offers/bulk-action', {
        action,
        offerIds: ids.map(id => id.toHexString()),
        ...(action === 'delete' ? { reason: 'Doublon' } : {}),
      });
      return reply;
    }

    async function bulkDelete(ids: Types.ObjectId[]): Promise<Reply & { data: unknown }> {
      const reply = await bulk('delete', ids);
      return reply;
    }

    it('the admin bulk delete leaves an offer reserved meanwhile, and reports it failed', async () => {
      const reserved = await put(OfferStatus.ACTIVE);
      const free = await put(OfferStatus.ACTIVE);
      beforeFirstOfferWrite(reserveOne(reserved));

      const r = await bulkDelete([reserved, free]);

      expect({ status: r.status, data: r.data }).toEqual({
        status: 200,
        data: {
          processed: 1,
          failed: [reserved.toHexString()],
          failedCount: 1,
          failedReasons: { [reserved.toHexString()]: 'OFFER_HAS_RESERVATIONS' },
        },
      });
      const [a, b] = [await stored(reserved), await stored(free)];
      expect({
        reserved: a['isDeleted'],
        free: b['isDeleted'],
        held: a['reservedQuantity'],
      }).toEqual({ reserved: false, free: true, held: 1 });
    });

    it('the admin bulk delete never rewrites the record of an offer already deleted, and says it is gone', async () => {
      const deletedAt = new Date(Date.now() - HOUR_MS);
      const gone = await put(OfferStatus.CANCELLED, {
        isDeleted: true,
        isActive: false,
        deletedAt,
        deletedBy: owner.toHexString(),
        deletionReason: 'Merchant deletion',
      });
      const before = await stored(gone);

      const r = await bulkDelete([gone]);

      expect({ status: r.status, data: r.data }).toEqual({
        status: 200,
        data: {
          processed: 0,
          failed: [gone.toHexString()],
          failedCount: 1,
          failedReasons: { [gone.toHexString()]: 'OFFER_NOT_FOUND' },
        },
      });
      expect(await stored(gone)).toEqual(before);
    });

    it.each([
      ['an administrator', ADMIN, 'Admin deletion'],
      ['the owner', OWNER, 'Merchant deletion'],
    ] as const)(
      'DELETE /offers/:id by %s records who and the default reason',
      async (_w, who, reason) => {
        const id = await put(OfferStatus.ACTIVE);

        await send(who, 'DELETE', `/offers/${id.toHexString()}`);

        const after = await stored(id);
        expect({ reason: after['deletionReason'], by: after['deletedBy'] }).toEqual({
          reason,
          by: who.userId,
        });
      },
    );

    it('the admin bulk delete records the reason given', async () => {
      const id = await put(OfferStatus.ACTIVE);

      await bulkDelete([id]);

      const after = await stored(id);
      expect({ reason: after['deletionReason'], by: after['deletedBy'] }).toEqual({
        reason: 'Doublon',
        by: ADMIN.userId,
      });
    });

    it('the admin bulk disable leaves an offer reserved meanwhile visible, and reports it failed', async () => {
      const reserved = await put(OfferStatus.ACTIVE);
      const free = await put(OfferStatus.ACTIVE);
      beforeFirstOfferWrite(reserveOne(reserved));

      const r = await bulk('disable', [reserved, free]);

      expect({ status: r.status, data: r.data }).toEqual({
        status: 200,
        data: {
          processed: 1,
          failed: [reserved.toHexString()],
          failedCount: 1,
          failedReasons: { [reserved.toHexString()]: 'OFFER_HAS_RESERVATIONS' },
        },
      });
      const [a, b] = [await stored(reserved), await stored(free)];
      expect({
        reserved: a['isActive'],
        free: b['isActive'],
        held: a['reservedQuantity'],
      }).toEqual({ reserved: true, free: false, held: 1 });
    });

    // Decided: `processed` counts the offers the action leaves in the state
    // it asks for, those already in it included (the single route answers
    // OFFER_STATE_UNCHANGED for them), so a retry after a partial refusal
    // reports every offer that is now as asked, not only the ones this
    // request changed.
    it('the admin bulk disable counts an offer already hidden as processed', async () => {
      const hidden = await put(OfferStatus.ACTIVE, { isActive: false });
      const visible = await put(OfferStatus.ACTIVE);

      const r = await bulk('disable', [hidden, visible]);

      expect({ status: r.status, data: r.data }).toEqual({
        status: 200,
        data: { processed: 2, failed: [], failedCount: 0, failedReasons: {} },
      });
      expect([(await stored(hidden))['isActive'], (await stored(visible))['isActive']]).toEqual([
        false,
        false,
      ]);
    });
  });

  // ── 6b. A bulk action is the single-offer route, once per offer ──────────

  /**
   * Every admin bulk action runs, for each offer, what its single-offer
   * route runs. Each row puts two identical offers in one starting state,
   * sends one to the single route and the other to the bulk action, and
   * compares what each answered, what each stored and which cached lists
   * each purged. A rule added to one path and not the other fails here.
   */
  type AdminAction = 'enable' | 'disable' | 'feature' | 'unfeature' | 'delete';

  const SINGLE_ROUTE: Record<AdminAction, (id: string) => ['PATCH' | 'DELETE', string]> = {
    enable: id => ['PATCH', `/offers/${id}/enable`],
    disable: id => ['PATCH', `/offers/${id}/disable`],
    feature: id => ['PATCH', `/offers/${id}/feature`],
    unfeature: id => ['PATCH', `/offers/${id}/unfeature`],
    delete: id => ['DELETE', `/offers/${id}`],
  };

  type StartKey =
    | 'visible'
    | 'hidden'
    | 'draft'
    | 'reserved'
    | 'soldOut'
    | 'expired'
    | 'cancelled'
    | 'suspended'
    | 'featured'
    | 'deleted'
    | 'lapsed'
    | 'missing';

  const someoneElse = new Types.ObjectId();
  const anHourAgo = (): Date => new Date(Date.now() - HOUR_MS);

  /** The starting states; `null` is an id no offer has. */
  const START: Record<StartKey, [OfferStatus, Json] | null> = {
    visible: [OfferStatus.ACTIVE, {}],
    hidden: [OfferStatus.ACTIVE, { isActive: false }],
    draft: [OfferStatus.DRAFT, { isActive: false }],
    reserved: [OfferStatus.ACTIVE, { reservedQuantity: 1 }],
    soldOut: [OfferStatus.SOLD_OUT, { soldQuantity: 5 }],
    expired: [
      OfferStatus.EXPIRED,
      { availableFrom: new Date(Date.now() - 3 * HOUR_MS), availableUntil: anHourAgo() },
    ],
    cancelled: [OfferStatus.CANCELLED, { isActive: false }],
    suspended: [OfferStatus.SUSPENDED, {}],
    featured: [
      OfferStatus.ACTIVE,
      {
        isFeaturedManual: true,
        isFeaturedAuto: true,
        featuredAt: anHourAgo(),
        featuredBy: someoneElse,
      },
    ],
    deleted: [
      OfferStatus.CANCELLED,
      {
        isDeleted: true,
        isActive: false,
        isFeaturedManual: true,
        deletedAt: anHourAgo(),
        deletedBy: owner.toHexString(),
        deletionReason: 'Merchant deletion',
      },
    ],
    // On sale and visible, its window passed before the expiry job ran: over.
    lapsed: [
      OfferStatus.ACTIVE,
      { availableFrom: new Date(Date.now() - 3 * HOUR_MS), availableUntil: anHourAgo() },
    ],
    missing: null,
  };

  // What the single route answers from each state: 'OK' (200), or the code
  // it refuses with. OFFER_STATE_UNCHANGED means the offer already is as
  // asked, which the bulk action counts as processed.
  const NOT_FOUND = 'OFFER_NOT_FOUND';
  const RESERVED = 'OFFER_HAS_RESERVATIONS';
  const NO_TOGGLE = 'OFFER_CANNOT_TOGGLE';
  const ALREADY = 'OFFER_STATE_UNCHANGED';
  const EXPECTED: Record<AdminAction, Record<StartKey, string>> = {
    // prettier-ignore
    enable: {
      visible: ALREADY, hidden: 'OK', draft: 'OK', reserved: ALREADY, soldOut: NO_TOGGLE,
      expired: NO_TOGGLE, cancelled: NO_TOGGLE, suspended: NO_TOGGLE, featured: ALREADY,
      deleted: NOT_FOUND, lapsed: NO_TOGGLE, missing: NOT_FOUND,
    },
    // prettier-ignore
    disable: {
      visible: 'OK', hidden: ALREADY, draft: ALREADY, reserved: RESERVED, soldOut: NO_TOGGLE,
      expired: NO_TOGGLE, cancelled: NO_TOGGLE, suspended: NO_TOGGLE, featured: 'OK',
      deleted: NOT_FOUND, lapsed: NO_TOGGLE, missing: NOT_FOUND,
    },
    // prettier-ignore
    feature: {
      visible: 'OK', hidden: 'OK', draft: 'OK', reserved: 'OK', soldOut: 'OK', expired: 'OK',
      cancelled: 'OK', suspended: 'OK', featured: 'OK', deleted: NOT_FOUND, lapsed: 'OK',
      missing: NOT_FOUND,
    },
    // prettier-ignore
    unfeature: {
      visible: 'OK', hidden: 'OK', draft: 'OK', reserved: 'OK', soldOut: 'OK', expired: 'OK',
      cancelled: 'OK', suspended: 'OK', featured: 'OK', deleted: NOT_FOUND, lapsed: 'OK',
      missing: NOT_FOUND,
    },
    // prettier-ignore
    delete: {
      visible: 'OK', hidden: 'OK', draft: 'OK', reserved: RESERVED, soldOut: 'OK', expired: 'OK',
      cancelled: 'OK', suspended: 'OK', featured: 'OK', deleted: NOT_FOUND, lapsed: 'OK',
      missing: NOT_FOUND,
    },
  };

  /**
   * A stored offer as the two paths are compared: no id, no write
   * timestamp, a date as "a date" (the two writes happen a moment apart),
   * and no deletion reason (the single route records its default, the bulk
   * action the reason the admin typed, checked on its own above).
   */
  async function comparable(id: Types.ObjectId): Promise<Json | null> {
    const doc = (await offerModel.collection.findOne({ _id: id } as never)) as Json | null;
    if (!doc) {
      return null;
    }
    const { _id, updatedAt: _u, deletionReason: _r, ...rest } = doc;
    return Object.fromEntries(
      Object.entries(rest).map(([k, v]) => [k, v instanceof Date ? 'a date' : v]),
    );
  }

  /** Two offers in the same starting state, or two ids no offer has. */
  async function twins(start: StartKey): Promise<[Types.ObjectId, Types.ObjectId]> {
    const state = START[start];
    if (!state) {
      return [new Types.ObjectId(), new Types.ObjectId()];
    }
    const [status, extra] = state;
    return [await put(status, extra), await put(status, extra)];
  }

  /** The cached lists invalidated (`invalidateNamespace`) since the last clear, in a stable order. */
  const purged = (): string[] =>
    invalidateNamespace.mock.calls.map(([namespace]) => String(namespace)).sort();

  async function bulkOf(
    action: AdminAction,
    ids: Types.ObjectId[],
  ): Promise<{ status: number; data: BulkData }> {
    const reply = await call(ADMIN, 'POST', '/admin/offers/bulk-action', {
      action,
      offerIds: ids.map(id => id.toHexString()),
      ...(action === 'delete' ? { reason: 'Doublon' } : {}),
    });
    return { status: reply.status, data: reply.data as BulkData };
  }

  interface BulkData {
    processed: number;
    failed: string[];
    failedCount: number;
    failedReasons: Record<string, string>;
  }

  describe.each(Object.keys(SINGLE_ROUTE) as AdminAction[])(
    'admin %s: the bulk action and the single route agree',
    action => {
      it.each(Object.keys(START) as StartKey[])('from %s', async start => {
        const [single, inBulk] = await twins(start);
        const expected = EXPECTED[action][start];

        invalidateNamespace.mockClear();
        const [method, path] = SINGLE_ROUTE[action](single.toHexString());
        const one = await send(ADMIN, method, path);
        const purgedBySingle = purged();

        invalidateNamespace.mockClear();
        const many = await bulkOf(action, [inBulk]);
        const purgedByBulk = purged();

        // The single route answers as the table says...
        expect(one.status === 200 ? 'OK' : one.code).toBe(expected);
        // ...and the bulk action answers the same for its offer.
        const key = inBulk.toHexString();
        const refused = expected !== 'OK' && expected !== ALREADY;
        expect({ status: many.status, data: many.data }).toEqual({
          status: 200,
          data: {
            processed: refused ? 0 : 1,
            failed: refused ? [key] : [],
            failedCount: refused ? 1 : 0,
            failedReasons: refused ? { [key]: expected } : {},
          },
        });
        // Every code it answers is one the web admin maps (`BULK_OFFER_REFUSAL_CODES`).
        for (const code of Object.values(many.data.failedReasons)) {
          expect(BULK_OFFER_REFUSAL_CODES).toContain(code);
        }
        // Same stored offer, same cached lists purged.
        expect(await comparable(inBulk)).toEqual(await comparable(single));
        expect(purgedByBulk).toEqual(purgedBySingle);
      });
    },
  );

  describe('the admin bulk actions, beyond one offer', () => {
    // What the single routes do, named, so the table above cannot pass by
    // both paths being wrong the same way.
    it('bulk feature records who featured it; bulk unfeature clears who and when', async () => {
      const id = await put(OfferStatus.ACTIVE);

      await bulkOf('feature', [id]);
      const featured = await stored(id);
      await bulkOf('unfeature', [id]);
      const unfeatured = await stored(id);

      expect({
        manual: featured['isFeaturedManual'],
        by: String(featured['featuredBy']),
        at: featured['featuredAt'] instanceof Date,
      }).toEqual({ manual: true, by: ADMIN.userId, at: true });
      expect({
        manual: unfeatured['isFeaturedManual'],
        by: unfeatured['featuredBy'],
        at: unfeatured['featuredAt'],
      }).toEqual({ manual: false, by: null, at: null });
    });

    it.each([
      ['feature', ['offers:featured:']],
      ['unfeature', ['offers:featured:']],
      ['delete', ['offers:featured:', 'offers:urgent:']],
      ['enable', ['offers:featured:', 'offers:urgent:']],
      ['disable', ['offers:featured:', 'offers:urgent:']],
    ] as const)(
      'bulk %s purges each cached list once, whatever the offer count',
      async (action, lists) => {
        const status = action === 'enable' ? { isActive: false } : {};
        const ids = [
          await put(OfferStatus.ACTIVE, status),
          await put(OfferStatus.ACTIVE, status),
          await put(OfferStatus.ACTIVE, status),
        ];
        invalidateNamespace.mockClear();

        const r = await bulkOf(action, ids);

        expect(r.data.processed).toBe(3);
        expect(purged()).toEqual([...lists].sort());
      },
    );

    it('a bulk action that changed nothing purges nothing', async () => {
      const reserved = await put(OfferStatus.ACTIVE, { reservedQuantity: 1 });
      invalidateNamespace.mockClear();

      const r = await bulkOf('delete', [reserved]);

      expect(r.data.failed).toEqual([reserved.toHexString()]);
      expect(purged()).toEqual([]);
    });

    it('a mixed request: each refused offer with its own reason, in request order, an id sent twice once', async () => {
      const soldOut = await put(OfferStatus.SOLD_OUT, { isActive: false });
      const draft = await put(OfferStatus.DRAFT, { isActive: false });
      const visible = await put(OfferStatus.ACTIVE);
      const missing = new Types.ObjectId();

      const r = await bulkOf('enable', [soldOut, draft, missing, visible, draft, soldOut]);

      expect(r.data).toEqual({
        processed: 2,
        failed: [soldOut.toHexString(), missing.toHexString()],
        failedCount: 2,
        failedReasons: {
          [soldOut.toHexString()]: 'OFFER_CANNOT_TOGGLE',
          [missing.toHexString()]: 'OFFER_NOT_FOUND',
        },
      });
      expect([
        (await stored(soldOut))['isActive'],
        (await stored(draft))['isActive'],
        (await stored(visible))['isActive'],
      ]).toEqual([false, true, true]);
    });

    /*
     * A failure that is not a refusal (the database drops the connection) at
     * one offer stops the action there: the offers before it stay written,
     * so they are purged from the cached lists and audited, and the admin
     * is told which were not done (that one and the ones after it), rather
     * than an error that says nothing of what was applied.
     */
    it('a failure part way stops there, and audits and reports what was applied', async () => {
      const ids = [
        await put(OfferStatus.ACTIVE),
        await put(OfferStatus.ACTIVE),
        await put(OfferStatus.ACTIVE),
      ];
      const [first, second, third] = ids.map(id => id.toHexString());
      const apply = service.applyAdminOfferAction.bind(service);
      jest
        .spyOn(service, 'applyAdminOfferAction')
        .mockImplementationOnce(apply)
        .mockRejectedValueOnce(new mongoose.mongo.MongoNetworkError('connection reset'));
      invalidateNamespace.mockClear();

      const r = await bulkOf('disable', ids);

      expect(r).toEqual({
        status: 200,
        data: {
          processed: 1,
          failed: [second, third],
          failedCount: 2,
          failedReasons: {
            [second as string]: 'BULK_ACTION_INTERRUPTED',
            [third as string]: 'BULK_ACTION_INTERRUPTED',
          },
        },
      });
      expect(await Promise.all(ids.map(async id => (await stored(id))['isActive']))).toEqual([
        false,
        true,
        true,
      ]);
      expect(purged()).toEqual(['offers:featured:', 'offers:urgent:']);
      expect(createAuditLog.mock.calls).toEqual([
        [
          expect.objectContaining({
            action: 'bulk_operation',
            newValue: {
              action: 'disable',
              offerCount: '1',
              offerIds: [first, second, third].join(','),
              interruptedAt: second,
            },
          }),
        ],
      ]);
    });

    it('a failure at the first offer writes nothing, purges nothing, and still audits the attempt', async () => {
      const id = await put(OfferStatus.ACTIVE);
      jest
        .spyOn(service, 'applyAdminOfferAction')
        .mockRejectedValueOnce(new mongoose.mongo.MongoNetworkError('connection reset'));
      invalidateNamespace.mockClear();

      const r = await bulkOf('disable', [id]);

      expect(r.data).toEqual({
        processed: 0,
        failed: [id.toHexString()],
        failedCount: 1,
        failedReasons: { [id.toHexString()]: 'BULK_ACTION_INTERRUPTED' },
      });
      expect((await stored(id))['isActive']).toBe(true);
      expect(purged()).toEqual([]);
      expect(createAuditLog).toHaveBeenCalledTimes(1);
    });

    it('a deleted offer bulk-featured is not featured once restored', async () => {
      const gone = await put(OfferStatus.CANCELLED, {
        isDeleted: true,
        isActive: false,
        isFeaturedManual: false,
        deletedAt: new Date(Date.now() - HOUR_MS),
      });

      await bulkOf('feature', [gone]);
      const restored = await call(ADMIN, 'POST', `/admin/offers/${gone.toHexString()}/restore`);

      expect(restored.status).toBe(200);
      expect((await stored(gone))['isFeaturedManual']).toBe(false);
    });
  });

  // ── 7. The status follows the total quantity ────────────────────────────

  describe('a new total quantity moves the offer between ACTIVE and SOLD_OUT', () => {
    // A slot that fits any quantity, so only the counts decide.
    const ANY_QUANTITY: Json = {
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 1, currentOrders: 0 }],
    };

    const counts = async (id: Types.ObjectId): Promise<Json> => {
      const after = await stored(id);
      return {
        status: after['status'],
        total: after['totalQuantity'],
        left:
          Number(after['totalQuantity']) -
          Number(after['reservedQuantity']) -
          Number(after['soldQuantity']),
      };
    };

    it('a sold-out offer given more bags goes back on sale, and can be reserved', async () => {
      for (const who of [OWNER, ADMIN]) {
        const id = await put(OfferStatus.SOLD_OUT, { ...ANY_QUANTITY, soldQuantity: 5 });

        const r = await send(who, 'PATCH', `/offers/${id.toHexString()}`, { totalQuantity: 7 });

        expect({ who: who.role, ...r }).toEqual({ who: who.role, ...OK });
        expect(await counts(id)).toEqual({ status: OfferStatus.ACTIVE, total: 7, left: 2 });
        await expect(service.reserveQuantity(id.toHexString(), 2)).resolves.toBeDefined();
      }
    });

    it('an offer cut to the bags already sold is sold out', async () => {
      const id = await put(OfferStatus.ACTIVE, { ...ANY_QUANTITY, soldQuantity: 3 });

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}`, { totalQuantity: 3 });

      expect(r).toEqual(OK);
      expect(await counts(id)).toEqual({ status: OfferStatus.SOLD_OUT, total: 3, left: 0 });
    });

    it('an administrator cutting it to reserved + sold sells it out', async () => {
      const id = await put(OfferStatus.ACTIVE, {
        ...ANY_QUANTITY,
        soldQuantity: 2,
        reservedQuantity: 2,
      });

      const r = await send(ADMIN, 'PATCH', `/offers/${id.toHexString()}`, { totalQuantity: 4 });

      expect(r).toEqual(OK);
      expect(await counts(id)).toEqual({ status: OfferStatus.SOLD_OUT, total: 4, left: 0 });
    });

    it('judged on the counts the write found, not the ones read before it', async () => {
      // 2 sold, 3 left when read; a customer reserves 1 before the write, so
      // cutting to 3 leaves nothing: sold out, not on sale with 0 left.
      const id = await put(OfferStatus.ACTIVE, { ...ANY_QUANTITY, soldQuantity: 2 });
      interleave(reserveOne(id));

      const r = await send(ADMIN, 'PATCH', `/offers/${id.toHexString()}`, { totalQuantity: 3 });

      expect(r).toEqual(OK);
      expect(await counts(id)).toEqual({ status: OfferStatus.SOLD_OUT, total: 3, left: 0 });
    });

    it('a change that leaves bags on an ACTIVE offer keeps it ACTIVE', async () => {
      const id = await put(OfferStatus.ACTIVE, { ...ANY_QUANTITY, soldQuantity: 2 });

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}`, { totalQuantity: 4 });

      expect(r).toEqual(OK);
      expect(await counts(id)).toEqual({ status: OfferStatus.ACTIVE, total: 4, left: 2 });
    });

    it('the same total sent back with an edit leaves a merchant-marked sold out alone', async () => {
      // Sold out by the merchant with bags left; the form sends its total back.
      const id = await put(OfferStatus.SOLD_OUT, { ...ANY_QUANTITY, soldQuantity: 2 });

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}`, {
        title: 'Panier renomme',
        totalQuantity: 5,
      });

      expect(r).toEqual(OK);
      expect(await counts(id)).toEqual({ status: OfferStatus.SOLD_OUT, total: 5, left: 3 });
    });

    it('a status sent with the quantity is the one kept', async () => {
      const id = await put(OfferStatus.ACTIVE, { ...ANY_QUANTITY, soldQuantity: 2 });

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}`, {
        status: OfferStatus.SOLD_OUT,
        totalQuantity: 6,
      });

      expect(r).toEqual(OK);
      expect(await counts(id)).toEqual({ status: OfferStatus.SOLD_OUT, total: 6, left: 4 });
    });

    /*
     * The move a new total makes is a status move, judged by the status
     * machine like one sent: an offer whose window has passed is over (the
     * expiry job leaves one that sold every bag SOLD_OUT, and an ACTIVE one
     * is over before it runs), so more bags do not put it back on sale and
     * fewer do not make it a sell-out.
     */
    describe('on an offer whose window has passed', () => {
      const passed: Json = {
        ...ANY_QUANTITY,
        availableFrom: new Date(Date.now() - 5 * HOUR_MS),
        availableUntil: new Date(Date.now() - 60_000),
      };

      it.each([
        ['a sold-out offer that sold every bag, given more', OfferStatus.SOLD_OUT, 5, 7],
        ['an active offer, cut to the bags sold', OfferStatus.ACTIVE, 3, 3],
      ] as const)('%s: refused, nothing written', async (_what, status, sold, total) => {
        for (const who of [OWNER, ADMIN]) {
          const id = await put(status, { ...passed, soldQuantity: sold });
          const before = await stored(id);

          const r = await send(who, 'PATCH', `/offers/${id.toHexString()}`, {
            totalQuantity: total,
          });

          expect({ who: who.role, ...r }).toEqual({ who: who.role, ...WINDOW_PASSED });
          expect(await stored(id)).toEqual(before);
        }
      });

      it.each([
        ['an active offer keeping bags left', OfferStatus.ACTIVE, 1, 4, OfferStatus.ACTIVE],
        ['an expired offer', OfferStatus.EXPIRED, 1, 4, OfferStatus.EXPIRED],
      ] as const)(
        '%s: a total that moves no status is an edit',
        async (_what, status, sold, total, after) => {
          const id = await put(status, { ...passed, soldQuantity: sold });

          const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}`, {
            totalQuantity: total,
          });

          expect(r).toEqual(OK);
          expect((await counts(id))['status']).toBe(after);
          expect((await counts(id))['total']).toBe(total);
        },
      );

      it('the status the new total was judged on changing meanwhile: 409, nothing written', async () => {
        const id = await put(OfferStatus.SOLD_OUT, {
          ...ANY_QUANTITY,
          soldQuantity: 5,
        });
        interleave(async () => {
          await offerModel.collection.updateOne(
            { _id: id } as never,
            { $set: { status: OfferStatus.EXPIRED } } as never,
          );
        });

        const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}`, { totalQuantity: 7 });

        expect(r).toEqual(CHANGED);
        expect(await counts(id)).toEqual({ status: OfferStatus.EXPIRED, total: 5, left: 0 });
      });
    });
  });

  // ── 7b. An administrator's reservation follows the stock too ─────────────

  /*
   * `PATCH /offers/:id/reserve` and `/cancel-reservation` change the bags
   * left like an order's reservation does, so the status follows them by
   * the same rule (`syncSoldOutStatus`).
   */
  describe('PATCH /offers/:id/reserve and /cancel-reservation move the offer between ACTIVE and SOLD_OUT', () => {
    const left = async (id: Types.ObjectId): Promise<Json> => {
      const after = await stored(id);
      return { status: after['status'], reserved: after['reservedQuantity'] };
    };

    it('reserving the last bags sells it out; cancelling one puts it back on sale', async () => {
      const id = await put(OfferStatus.ACTIVE, { soldQuantity: 3 });
      invalidateNamespace.mockClear();

      const reserved = await call(ADMIN, 'PATCH', `/offers/${id.toHexString()}/reserve`, {
        quantity: 2,
      });

      expect({ status: reserved.status, code: reserved.code }).toEqual(OK);
      expect((reserved.data as Json)['offer']).toMatchObject({ status: OfferStatus.SOLD_OUT });
      expect(await left(id)).toEqual({ status: OfferStatus.SOLD_OUT, reserved: 2 });
      expect(purged()).toEqual(['offers:featured:', 'offers:urgent:']);

      invalidateNamespace.mockClear();
      const cancelled = await call(
        ADMIN,
        'PATCH',
        `/offers/${id.toHexString()}/cancel-reservation`,
        { quantity: 1 },
      );

      expect({ status: cancelled.status, code: cancelled.code }).toEqual(OK);
      expect(cancelled.data).toMatchObject({ status: OfferStatus.ACTIVE });
      expect(await left(id)).toEqual({ status: OfferStatus.ACTIVE, reserved: 1 });
      expect(purged()).toEqual(['offers:featured:', 'offers:urgent:']);
    });

    it('a reservation that leaves bags keeps it ACTIVE and purges nothing', async () => {
      const id = await put(OfferStatus.ACTIVE, { soldQuantity: 1 });
      invalidateNamespace.mockClear();

      const r = await call(ADMIN, 'PATCH', `/offers/${id.toHexString()}/reserve`, {
        quantity: 2,
      });

      expect({ status: r.status, code: r.code }).toEqual(OK);
      expect(await left(id)).toEqual({ status: OfferStatus.ACTIVE, reserved: 2 });
      expect(purged()).toEqual([]);
    });

    /*
     * A cancel ends bags that were reserved: never more than are, so the
     * count never goes below zero (the offer would show bags it does not
     * have). The check is in the write, so a reservation ending meanwhile
     * is judged on the count as it is.
     */
    it.each([
      ['more than are reserved', { reservedQuantity: 1 }, 2],
      ['none reserved', {}, 1],
    ] as const)('cancelling %s is refused, nothing written', async (_what, extra, quantity) => {
      const id = await put(OfferStatus.ACTIVE, extra);
      const before = await stored(id);
      invalidateNamespace.mockClear();

      const r = await send(ADMIN, 'PATCH', `/offers/${id.toHexString()}/cancel-reservation`, {
        quantity,
      });

      expect(r).toEqual({ status: 400, code: 'STOCK_RESERVATION_INVALID' });
      expect(await stored(id)).toEqual(before);
      expect(purged()).toEqual([]);
    });

    it.each([0, -3])('cancelling a quantity of %p is refused, nothing written', async quantity => {
      const id = await put(OfferStatus.ACTIVE, { reservedQuantity: 2 });
      const before = await stored(id);

      const r = await send(ADMIN, 'PATCH', `/offers/${id.toHexString()}/cancel-reservation`, {
        quantity,
      });

      expect(r).toEqual({ status: 400, code: 'QUANTITY_ABOVE_ZERO' });
      expect(await stored(id)).toEqual(before);
    });

    it('cancelling on an offer that does not exist answers OFFER_NOT_FOUND', async () => {
      const r = await send(
        ADMIN,
        'PATCH',
        `/offers/${new Types.ObjectId().toHexString()}/cancel-reservation`,
        { quantity: 1 },
      );

      expect(r).toEqual({ status: 404, code: 'OFFER_NOT_FOUND' });
    });

    /*
     * `reservedQuantity` also counts the bags customers' open orders hold.
     * Only what is left above them is the administrator's: releasing an
     * order's bags would put them on sale while the customer still comes for
     * them. Each order below is stored as the order flow leaves it, with its
     * bags already inside `reservedQuantity`.
     */
    describe("never releases bags customers' orders hold", () => {
      const orders = () => connection.collection('orders');

      afterEach(async () => {
        await orders().deleteMany({});
      });

      /** An order of shop A for `lines` ([offer, bags]), in `status`. */
      const order = async (
        status: OrderStatus,
        lines: ReadonlyArray<readonly [Types.ObjectId, number]>,
      ): Promise<void> => {
        await orders().insertOne({
          establishmentId: establishmentA,
          customerId: new Types.ObjectId(),
          status,
          items: lines.map(([offerId, quantity]) => ({ offerId, quantity, totalPrice: 8 })),
          createdAt: new Date(),
        });
      };

      const cancel = async (id: Types.ObjectId, quantity: number): Promise<Reply> => {
        const reply = await send(ADMIN, 'PATCH', `/offers/${id.toHexString()}/cancel-reservation`, {
          quantity,
        });
        return reply;
      };

      it("releases the administrator's bags and refuses the orders' ones, naming how many are free", async () => {
        // 3 reserved: 2 by a confirmed order, 1 by the administrator.
        const id = await put(OfferStatus.ACTIVE, { reservedQuantity: 3 });
        await order(OrderStatus.CONFIRMED, [[id, 2]]);

        caller = ADMIN;
        const res = await fetch(`${base}/offers/${id.toHexString()}/cancel-reservation`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ quantity: 2 }),
        });
        const refused = (await res.json()) as Json;
        expect([res.status, refused['code'], refused['message']]).toEqual([
          400,
          'RESERVATION_HELD_BY_ORDERS',
          "Customers' orders hold some of these bags. You can release up to 1.",
        ]);
        expect((await stored(id))['reservedQuantity']).toBe(3);

        expect(await cancel(id, 1)).toEqual(OK);
        expect((await stored(id))['reservedQuantity']).toBe(2);

        // Only the order's bags are left: nothing more to release.
        expect(await cancel(id, 1)).toEqual({ status: 400, code: 'RESERVATION_HELD_BY_ORDERS' });
        expect((await stored(id))['reservedQuantity']).toBe(2);
      });

      it.each(OPEN_ORDER_STATUSES)('an order in %s holds its bags', async status => {
        const id = await put(OfferStatus.SOLD_OUT, { reservedQuantity: 5 });
        await order(status, [[id, 5]]);
        const before = await stored(id);
        invalidateNamespace.mockClear();

        expect(await cancel(id, 1)).toEqual({ status: 400, code: 'RESERVATION_HELD_BY_ORDERS' });
        expect(await stored(id)).toEqual(before);
        expect(purged()).toEqual([]);
      });

      it.each([...FULFILLED_ORDER_STATUSES, ...ENDED_ORDER_STATUSES])(
        'an order in %s holds nothing: its reservation already ended',
        async status => {
          const id = await put(OfferStatus.ACTIVE, { reservedQuantity: 2 });
          await order(status, [[id, 2]]);

          expect(await cancel(id, 2)).toEqual(OK);
          expect((await stored(id))['reservedQuantity']).toBe(0);
        },
      );

      it("counts only this offer's line of an order, and no other offer's order", async () => {
        const id = await put(OfferStatus.ACTIVE, { reservedQuantity: 4 });
        const other = await put(OfferStatus.ACTIVE, { reservedQuantity: 3 });
        await order(OrderStatus.READY_FOR_PICKUP, [
          [other, 3],
          [id, 1],
        ]);
        await order(OrderStatus.PENDING, [[other, 2]]);

        // 4 reserved, 1 held by the order: 3 are the administrator's.
        expect(await cancel(id, 4)).toEqual({ status: 400, code: 'RESERVATION_HELD_BY_ORDERS' });
        expect(await cancel(id, 3)).toEqual(OK);
        expect((await stored(id))['reservedQuantity']).toBe(1);
      });

      it('still answers STOCK_RESERVATION_INVALID for more than are reserved at all', async () => {
        const id = await put(OfferStatus.ACTIVE, { reservedQuantity: 2 });
        await order(OrderStatus.CONFIRMED, [[id, 1]]);

        expect(await cancel(id, 3)).toEqual({ status: 400, code: 'STOCK_RESERVATION_INVALID' });
      });
    });

    it('cancelling the reservations that sold it out puts it back on sale', async () => {
      // Sold out with every bag sold or reserved; the reservation ends: bags are back.
      const id = await put(OfferStatus.SOLD_OUT, { soldQuantity: 3, reservedQuantity: 2 });

      const r = await call(ADMIN, 'PATCH', `/offers/${id.toHexString()}/cancel-reservation`, {
        quantity: 2,
      });

      expect({ status: r.status, code: r.code }).toEqual(OK);
      expect(await left(id)).toEqual({ status: OfferStatus.ACTIVE, reserved: 0 });
    });
  });

  // ── 8. Reactivation judges the status the offer is really in ────────────

  describe('reactivating an ACTIVE offer whose window passed, before the expiry job', () => {
    const passed: Json = {
      availableFrom: new Date(Date.now() - 5 * HOUR_MS),
      availableUntil: new Date(Date.now() - 60_000),
      soldQuantity: 2,
    };

    it('is a reactivation: new window, counts reset, a new publication', async () => {
      const id = await put(OfferStatus.ACTIVE, {
        ...passed,
        publishedAt: new Date(Date.now() - 6 * HOUR_MS),
      });
      const before = Date.now();

      const r = await reactivate(OWNER, id);

      expect(r).toEqual(OK);
      const after = await stored(id);
      expect({
        status: after['status'],
        sold: after['soldQuantity'],
        open: (after['availableUntil'] as Date).getTime() > Date.now(),
        republished: (after['publishedAt'] as Date).getTime() >= before - 1000,
      }).toEqual({ status: OfferStatus.ACTIVE, sold: 0, open: true, republished: true });
      expect(await listedOn(owner)).toBe(todayTunis());
    });

    it('is still refused while customers hold reservations', async () => {
      const id = await put(OfferStatus.ACTIVE, { ...passed, reservedQuantity: 1 });
      const before = await stored(id);

      const r = await reactivate(OWNER, id);

      expect(r).toEqual(HAS_RESERVATIONS);
      expect(await stored(id)).toEqual(before);
    });

    it('the expiry job marking it between the check and the write: 409, nothing written', async () => {
      const id = await put(OfferStatus.ACTIVE, passed);
      interleave(async () => {
        await service.updateExpiredOffers();
      });

      const r = await reactivate(OWNER, id);

      expect(r).toEqual(CHANGED);
      const after = await stored(id);
      expect({ status: after['status'], sold: after['soldQuantity'] }).toEqual({
        status: OfferStatus.EXPIRED,
        sold: 2,
      });
    });
  });

  // ── 9. A publication is visible ──────────────────────────────────────────

  describe('publishing puts the offer where customers see it', () => {
    it('undoing the cancel of a restored offer makes it visible and reservable', async () => {
      const id = await put(OfferStatus.CANCELLED, {
        isDeleted: true,
        isActive: false,
        deletedAt: new Date(),
        deletedBy: owner.toHexString(),
        deletionReason: 'Merchant deletion',
      });
      await send(ADMIN, 'POST', `/admin/offers/${id.toHexString()}/restore`);

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}/status`, {
        status: OfferStatus.ACTIVE,
      });

      expect(r).toEqual(OK);
      const after = await stored(id);
      expect({ status: after['status'], isActive: after['isActive'] }).toEqual({
        status: OfferStatus.ACTIVE,
        isActive: true,
      });
      await expect(service.reserveQuantity(id.toHexString(), 1)).resolves.toBeDefined();
    });

    it.each([
      ['PATCH /offers/:id/status', '/status'],
      ['PATCH /offers/:id', ''],
    ] as const)('%s: a hidden draft published is visible', async (_r, suffix) => {
      const id = await put(OfferStatus.DRAFT, { isActive: false });

      const r = await send(MANAGER, 'PATCH', `/offers/${id.toHexString()}${suffix}`, {
        status: OfferStatus.ACTIVE,
      });

      expect(r).toEqual(OK);
      expect((await stored(id))['isActive']).toBe(true);
    });

    it('active sent to an offer the merchant hid on sale is not a publication: it stays hidden', async () => {
      const id = await put(OfferStatus.ACTIVE, { isActive: false });

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}/status`, {
        status: OfferStatus.ACTIVE,
      });

      expect(r).toEqual(OK);
      expect((await stored(id))['isActive']).toBe(false);
    });
  });

  // ── 10. The listing streak is the shop owner's ───────────────────────────

  describe('a location manager publishing', () => {
    it.each([
      [
        'PATCH /offers/:id/status',
        async (id: Types.ObjectId): Promise<Reply> => {
          const reply = await send(MANAGER, 'PATCH', `/offers/${id.toHexString()}/status`, {
            status: OfferStatus.ACTIVE,
          });
          return reply;
        },
      ],
      [
        'PATCH /offers/:id',
        async (id: Types.ObjectId): Promise<Reply> => {
          const reply = await send(MANAGER, 'PATCH', `/offers/${id.toHexString()}`, {
            status: OfferStatus.ACTIVE,
          });
          return reply;
        },
      ],
      [
        'PATCH /offers/:id/reactivate',
        async (id: Types.ObjectId): Promise<Reply> => {
          const reply = await reactivate(MANAGER, id);
          return reply;
        },
      ],
    ] as const)('%s counts for the merchant who owns the shop', async (route, publish) => {
      const id = await put(
        route.endsWith('reactivate') ? OfferStatus.CANCELLED : OfferStatus.DRAFT,
      );

      const r = await publish(id);

      expect(r).toEqual(OK);
      expect(await listedOn(owner)).toBe(todayTunis());
      const managerRow = (await userModel.collection.findOne({ _id: manager } as never)) as Json;
      expect(managerRow['lastListedDate']).toBeUndefined();
    });

    it('the manager reads the streak of the merchant who owns the shop', async () => {
      await userModel.collection.updateOne(
        { _id: owner } as never,
        {
          $set: {
            listingStreak: 4,
            longestStreak: 9,
            lastListedDate: todayTunis(),
            streakFreezeCount: 1,
          },
        } as never,
      );

      const asManager = await call(MANAGER, 'GET', '/sustainability/streak');
      const asOwner = await call(OWNER, 'GET', '/sustainability/streak');

      const shown = (r: { data: unknown }) => {
        const d = r.data as Json;
        return {
          current: d['currentStreak'],
          longest: d['longestStreak'],
          today: d['listedToday'],
        };
      };
      expect({ status: asManager.status, ...shown(asManager) }).toEqual({
        status: 200,
        current: 4,
        longest: 9,
        today: true,
      });
      expect(shown(asOwner)).toEqual(shown(asManager));
    });

    it('a manager whose shop has no owner on record sees an empty streak, not anyone else', async () => {
      const stray: Caller = {
        ...MANAGER,
        assignedEstablishmentId: new Types.ObjectId().toHexString(),
      };
      // The owner's streak, and one the manager's own row kept from before
      // listings counted for the owner: neither is shown.
      for (const [who, days] of [
        [owner, 4],
        [manager, 2],
      ] as const) {
        await userModel.collection.updateOne(
          { _id: who } as never,
          { $set: { listingStreak: days, lastListedDate: todayTunis() } } as never,
        );
      }

      const r = await call(stray, 'GET', '/sustainability/streak');

      expect({ status: r.status, current: (r.data as Json)['currentStreak'] }).toEqual({
        status: 200,
        current: 0,
      });
    });
  });
  // ── 11. Back on sale only with a bag to sell ────────────────────────────

  describe('putting an offer back on sale with no bag left', () => {
    const NO_BAGS_LEFT: Reply = { status: 400, code: 'OFFER_NO_BAGS_LEFT' };
    const ROUTES = [
      ['PATCH /offers/:id/status', '/status'],
      ['PATCH /offers/:id', ''],
    ] as const;
    // A slot that fits any quantity, so only the counts decide.
    const ANY_QUANTITY: Json = {
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 1, currentOrders: 0 }],
    };

    it.each(ROUTES)(
      '%s: a sold-out offer whose every bag is sold or reserved stays sold out, for anyone',
      async (_r, suffix) => {
        for (const who of [OWNER, MANAGER, ADMIN]) {
          const id = await put(OfferStatus.SOLD_OUT, { soldQuantity: 3, reservedQuantity: 2 });

          const r = await send(who, 'PATCH', `/offers/${id.toHexString()}${suffix}`, {
            status: OfferStatus.ACTIVE,
          });

          // An administrator gets past the reservation rule of `update()`,
          // so this is the bag rule answering for every caller.
          expect({ who: who.role, ...r }).toEqual({ who: who.role, ...NO_BAGS_LEFT });
          const after = await stored(id);
          expect({ status: after['status'], publishedAt: after['publishedAt'] }).toEqual({
            status: OfferStatus.SOLD_OUT,
            publishedAt: undefined,
          });
        }
      },
    );

    it('undoing the cancel of an offer that sold every bag is refused too', async () => {
      const id = await put(OfferStatus.CANCELLED, { soldQuantity: 5, isActive: false });

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}/status`, {
        status: OfferStatus.ACTIVE,
      });

      expect(r).toEqual(NO_BAGS_LEFT);
      expect((await stored(id))['status']).toBe(OfferStatus.CANCELLED);
    });

    it('no publication is recorded for it: the listing streak does not move', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { soldQuantity: 5 });

      await send(OWNER, 'PATCH', `/offers/${id.toHexString()}/status`, {
        status: OfferStatus.ACTIVE,
      });

      await new Promise(resolve => setTimeout(resolve, 100));
      const user = (await userModel.collection.findOne({ _id: owner } as never)) as Json;
      expect(user['lastListedDate']).toBeUndefined();
    });

    it.each(ROUTES)(
      '%s: a sold-out offer with a bag left goes back on sale',
      async (_r, suffix) => {
        const id = await put(OfferStatus.SOLD_OUT, { soldQuantity: 4 });

        const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}${suffix}`, {
          status: OfferStatus.ACTIVE,
        });

        expect(r).toEqual(OK);
        expect((await stored(id))['status']).toBe(OfferStatus.ACTIVE);
      },
    );

    it('PATCH /offers/:id raising the quantity in the same request puts it back on sale', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { ...ANY_QUANTITY, soldQuantity: 5 });

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}`, {
        status: OfferStatus.ACTIVE,
        totalQuantity: 7,
      });

      expect(r).toEqual(OK);
      const after = await stored(id);
      expect({ status: after['status'], total: after['totalQuantity'] }).toEqual({
        status: OfferStatus.ACTIVE,
        total: 7,
      });
    });

    it('PATCH /offers/:id with a quantity that still leaves no bag is refused', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { ...ANY_QUANTITY, soldQuantity: 5 });

      const r = await send(ADMIN, 'PATCH', `/offers/${id.toHexString()}`, {
        status: OfferStatus.ACTIVE,
        totalQuantity: 5,
      });

      expect(r).toEqual(NO_BAGS_LEFT);
      expect((await stored(id))['status']).toBe(OfferStatus.SOLD_OUT);
    });

    it.each(ROUTES)(
      '%s: the last bags taken between the check and the write stop it',
      async (_r, suffix) => {
        // 2 bags left when read; an administrator cuts the total to the 3
        // sold before the write lands, so nothing would be left to sell.
        const id = await put(OfferStatus.SOLD_OUT, { soldQuantity: 3 });
        interleave(async () => {
          await offerModel.collection.updateOne(
            { _id: id } as never,
            { $set: { totalQuantity: 3 } } as never,
          );
        });

        const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}${suffix}`, {
          status: OfferStatus.ACTIVE,
        });

        expect(r).toEqual(NO_BAGS_LEFT);
        expect((await stored(id))['status']).toBe(OfferStatus.SOLD_OUT);
      },
    );
  });

  // ── 12. An edit never lands on an offer deleted meanwhile ───────────────

  describe('an edit judged before the offer was deleted', () => {
    const ANY_QUANTITY: Json = {
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 1, currentOrders: 0 }],
    };

    it.each([
      ['a field', { title: 'Panier renomme' }],
      ['the quantity (the transaction path)', { totalQuantity: 4 }],
    ] as const)('changing %s answers not found and writes nothing', async (_w, body) => {
      const id = await put(OfferStatus.ACTIVE, ANY_QUANTITY);
      interleave(async () => {
        await offerModel.collection.updateOne(
          { _id: id } as never,
          { $set: { isDeleted: true, status: OfferStatus.CANCELLED, isActive: false } } as never,
        );
      });
      const before = await stored(id);

      const r = await send(OWNER, 'PATCH', `/offers/${id.toHexString()}`, body);

      expect(r).toEqual({ status: 404, code: 'OFFER_NOT_FOUND' });
      // Deleted as the concurrent request left it, nothing of the edit on it.
      expect(await stored(id)).toEqual({
        ...before,
        isDeleted: true,
        status: OfferStatus.CANCELLED,
        isActive: false,
      });
    });
  });
});
