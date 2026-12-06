/**
 * What `PATCH /offers/:id` and `PATCH /offers/:id/status` may do to an offer,
 * judged on the status it is in, over real HTTP against a real MongoDB.
 *
 * The status machine (`utils/offer-status-machine.util.ts`):
 *
 * - DRAFT, ACTIVE, SOLD_OUT: may move to any status the caller may set, and
 *   their window may move.
 * - EXPIRED (or ACTIVE / SOLD_OUT whose window has passed, before the expiry
 *   job marks it): over. It may only be cancelled; its window does not move.
 *   It goes back on sale through `PATCH /offers/:id/reactivate`, which sets
 *   new dates and resets the counts. Answer: OFFER_WINDOW_PASSED.
 * - CANCELLED: may only go back on sale in the window it already has (undoing
 *   the cancel); no new dates. Answer: OFFER_CANCELLED.
 * - SUSPENDED: only an administrator changes its status (OFFER_SUSPENDED).
 *
 * What was wrong:
 * - `PATCH /offers/:id` could move the end of the window into the past.
 * - An expired or cancelled offer went back on sale with new dates through
 *   `PATCH /offers/:id`, or through DRAFT / SOLD_OUT and then new dates,
 *   keeping its sold and reserved counts and its pickup slot counters.
 * - The checks were read, then the write ran unconditionally: a customer who
 *   reserved in between, or the expiry job running in between, did not stop
 *   the change.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole, UserStatus } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
} from '../../establishments/schemas/establishment.schema';
import { OffersController } from '../offers.controller';
import { OffersService } from '../offers.service';
import { OfferSchema, OfferStatus } from '../schemas/offer.schema';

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
const WINDOW_PASSED: Reply = { status: 400, code: 'OFFER_WINDOW_PASSED' };
const CANCELLED: Reply = { status: 400, code: 'OFFER_CANCELLED' };
const SUSPENDED: Reply = { status: 403, code: 'OFFER_SUSPENDED' };
const PAUSED: Reply = { status: 400, code: 'OFFER_PAUSED' };
const HAS_RESERVATIONS: Reply = { status: 400, code: 'OFFER_HAS_RESERVATIONS' };
const END_IN_PAST: Reply = { status: 400, code: 'OFFER_END_IN_PAST' };
const CHANGED: Reply = { status: 409, code: 'OFFER_CHANGED' };

describe('Offer updates follow the offer status machine (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<never>;
  let service: OffersService;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  const uploadFiles = jest.fn().mockResolvedValue([{ downloadURL: 'https://img.test/new.jpg' }]);
  const invalidateNamespace = jest.fn().mockResolvedValue(undefined);
  const recordListing = jest.fn().mockResolvedValue(undefined);
  const logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() };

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
      dbName: `offer_update_lifecycle_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<never>;
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    await connection.collection('users').insertMany([
      {
        _id: owner,
        role: 'merchant',
        status: UserStatus.ACTIVE,
        firstName: 'Amel',
        lastName: 'Owner',
      },
      { _id: manager, role: 'location_manager', firstName: 'Mehdi', lastName: 'Manager' },
    ]);

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel,
      establishmentsService,
      cacheService: { invalidateNamespace },
      streakService: { recordListing },
      logger,
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [OffersController],
      providers: [
        { provide: OffersService, useValue: service },
        { provide: SupabaseStorageService, useValue: { uploadFiles } },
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

    await establishmentModel.collection.insertOne({
      _id: establishmentA,
      ownerId: owner,
      name: 'Boulangerie A',
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      subscriptionStatus: 'paid',
      // A paid store with no period end is stopped (storeStopCode), as the scan stops it.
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
    jest.clearAllMocks();
    // Re-armed: `jest.restoreAllMocks()` below also drops a jest.fn() implementation.
    uploadFiles.mockResolvedValue([{ downloadURL: 'https://img.test/new.jpg' }]);
    invalidateNamespace.mockResolvedValue(undefined);
    recordListing.mockResolvedValue(undefined);
    await offerModel.collection.deleteMany({});
    // An administrator's cancel in one test stops the shop's publications for
    // the day (owner, 2026-12-02): each test starts from a shop that may publish.
    await connection.model(Establishment.name).collection.updateMany(
      {},
      {
        $unset: { publishingStop: '' },
      },
    );
  });

  const as = (role: UserRole, userId: Types.ObjectId, assigned?: Types.ObjectId): Caller => ({
    userId: userId.toHexString(),
    role,
    ...(assigned ? { assignedEstablishmentId: assigned.toHexString() } : {}),
  });

  const ADMIN = as(UserRole.ADMIN, new Types.ObjectId());
  const OWNER = as(UserRole.MERCHANT, owner);
  const MANAGER = as(UserRole.LOCATION_MANAGER, manager, establishmentA);

  const label = (c: Caller): string => c.role;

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

  async function send(
    who: Caller,
    id: Types.ObjectId,
    suffix: '' | '/status' | '/reactivate' | '/enable',
    body: Json,
  ): Promise<Reply> {
    caller = who;
    const res = await fetch(`${base}/offers/${id.toHexString()}${suffix}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Json;
    return { status: res.status, code: json['code'] };
  }

  const inHours = (hours: number): string => new Date(Date.now() + hours * HOUR_MS).toISOString();

  /** `PATCH /offers/:id/reactivate` with a four-hour window opening in an hour. */
  const reactivate = async (who: Caller, id: Types.ObjectId): Promise<Reply> => {
    const r = await send(who, id, '/reactivate', {
      availableFrom: inHours(1),
      availableUntil: inHours(5),
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5 }],
      totalQuantity: 5,
    });
    return r;
  };

  const sixHours = inHours(6);
  const endsAtSixHours = (after: Json): boolean =>
    (after['availableUntil'] as Date).getTime() === new Date(sixHours).getTime();
  const statusIs =
    (status: OfferStatus) =>
    (after: Json): boolean =>
      after['status'] === status;

  /**
   * The changes the table below judges, each from every starting status, and
   * what the stored offer looks like once one is applied.
   */
  const ACTIONS = {
    edit: {
      suffix: '',
      body: { title: 'Panier corrige' },
      applied: (after: Json) => after['title'] === 'Panier corrige',
    },
    moveWindow: {
      suffix: '',
      body: { availableUntil: sixHours },
      applied: endsAtSixHours,
    },
    reopenWithNewDates: {
      suffix: '',
      body: { status: OfferStatus.ACTIVE, availableUntil: sixHours },
      applied: (after: Json) => statusIs(OfferStatus.ACTIVE)(after) && endsAtSixHours(after),
    },
    toDraft: {
      suffix: '/status',
      body: { status: OfferStatus.DRAFT },
      applied: statusIs(OfferStatus.DRAFT),
    },
    toActive: {
      suffix: '/status',
      body: { status: OfferStatus.ACTIVE },
      applied: statusIs(OfferStatus.ACTIVE),
    },
  } satisfies Record<
    string,
    { suffix: '' | '/status'; body: Json; applied: (after: Json) => boolean }
  >;

  type Action = keyof typeof ACTIONS;
  type Row = Record<Action, Reply>;

  /** What the owner and the assigned manager get, from each starting status. */
  const MERCHANT_EXPECTED: Record<OfferStatus, Row> = {
    [OfferStatus.DRAFT]: {
      edit: OK,
      moveWindow: OK,
      reopenWithNewDates: OK,
      toDraft: OK,
      toActive: OK,
    },
    [OfferStatus.ACTIVE]: {
      edit: OK,
      moveWindow: OK,
      reopenWithNewDates: OK,
      toDraft: OK,
      toActive: OK,
    },
    [OfferStatus.SOLD_OUT]: {
      edit: OK,
      moveWindow: OK,
      reopenWithNewDates: OK,
      toDraft: OK,
      toActive: OK,
    },
    [OfferStatus.EXPIRED]: {
      edit: OK,
      moveWindow: WINDOW_PASSED,
      reopenWithNewDates: WINDOW_PASSED,
      toDraft: WINDOW_PASSED,
      toActive: WINDOW_PASSED,
    },
    [OfferStatus.CANCELLED]: {
      edit: OK,
      moveWindow: CANCELLED,
      reopenWithNewDates: CANCELLED,
      toDraft: CANCELLED,
      // Undoing a cancel, in the window the offer already has.
      toActive: OK,
    },
    [OfferStatus.SUSPENDED]: {
      edit: OK,
      moveWindow: OK,
      reopenWithNewDates: SUSPENDED,
      toDraft: SUSPENDED,
      toActive: SUSPENDED,
    },
    // Back on sale only by resuming (`PATCH /offers/:id/resume`), for everyone.
    [OfferStatus.PAUSED]: {
      edit: OK,
      moveWindow: OK,
      reopenWithNewDates: PAUSED,
      toDraft: OK,
      toActive: PAUSED,
    },
  };

  /** An administrator lifts a suspension, but reopens an ended offer only by reactivating it. */
  const ADMIN_EXPECTED: Record<OfferStatus, Row> = {
    ...MERCHANT_EXPECTED,
    [OfferStatus.SUSPENDED]: {
      edit: OK,
      moveWindow: OK,
      reopenWithNewDates: OK,
      toDraft: OK,
      toActive: OK,
    },
  };

  /** The window each starting status is seeded with: an expired offer's has passed. */
  const START: Record<OfferStatus, Json> = {
    [OfferStatus.DRAFT]: {},
    [OfferStatus.ACTIVE]: {},
    [OfferStatus.SOLD_OUT]: {},
    [OfferStatus.EXPIRED]: {
      availableFrom: new Date(Date.now() - 5 * HOUR_MS),
      availableUntil: new Date(Date.now() - HOUR_MS),
    },
    [OfferStatus.CANCELLED]: {},
    [OfferStatus.SUSPENDED]: {},
    [OfferStatus.PAUSED]: {},
  };

  it('the tables cover every offer status', () => {
    const statuses = Object.values(OfferStatus).sort();
    expect(Object.keys(MERCHANT_EXPECTED).sort()).toEqual(statuses);
    expect(Object.keys(ADMIN_EXPECTED).sort()).toEqual(statuses);
    expect(Object.keys(START).sort()).toEqual(statuses);
  });

  describe.each(Object.values(OfferStatus))('from %s', from => {
    it.each(Object.keys(ACTIONS) as Action[])(
      '%s: the owner, the manager and an administrator get the expected answer',
      async action => {
        for (const [who, expected] of [
          [OWNER, MERCHANT_EXPECTED[from][action]],
          [MANAGER, MERCHANT_EXPECTED[from][action]],
          [ADMIN, ADMIN_EXPECTED[from][action]],
        ] as const) {
          const id = await put(from, START[from]);
          const before = await stored(id);
          const r = await send(who, id, ACTIONS[action].suffix, ACTIONS[action].body);

          expect({ who: label(who), ...r }).toEqual({ who: label(who), ...expected });
          if (expected.status === 200) {
            const applied = ACTIONS[action].applied(await stored(id));
            expect({ who: label(who), applied }).toEqual({ who: label(who), applied: true });
          } else {
            expect(await stored(id)).toEqual(before);
          }
        }
      },
    );
  });

  describe('an offer whose window passed is over before the expiry job marks it', () => {
    const passed = {
      availableFrom: new Date(Date.now() - 5 * HOUR_MS),
      availableUntil: new Date(Date.now() - 60_000),
    };

    it.each([OfferStatus.ACTIVE, OfferStatus.SOLD_OUT])(
      '%s past its window: no new dates, no draft, no sold out',
      async status => {
        for (const who of [OWNER, MANAGER, ADMIN]) {
          for (const action of ['moveWindow', 'reopenWithNewDates', 'toDraft'] as const) {
            const id = await put(status, passed);
            const before = await stored(id);
            const r = await send(who, id, ACTIONS[action].suffix, ACTIONS[action].body);

            expect({ who: label(who), action, ...r }).toEqual({
              who: label(who),
              action,
              ...WINDOW_PASSED,
            });
            expect(await stored(id)).toEqual(before);
          }
        }
      },
    );

    /**
     * A suspension does not stop the window: once it has passed, lifting the
     * suspension by an edit (new dates, a status) would put the offer back
     * on sale with its old sold and reserved counts and slot counters. It is
     * over, so it goes back on sale only through reactivation, and only an
     * administrator lifts the suspension that way.
     */
    describe('SUSPENDED past its window', () => {
      const suspendedPassed: Json = {
        ...passed,
        soldQuantity: 2,
        pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 2 }],
      };
      const EXPECTED: Record<
        'moveWindow' | 'reopenWithNewDates' | 'toDraft' | 'toActive',
        [Reply, Reply]
      > = {
        // [the owner and the manager, an administrator]
        moveWindow: [WINDOW_PASSED, WINDOW_PASSED],
        reopenWithNewDates: [SUSPENDED, WINDOW_PASSED],
        toDraft: [SUSPENDED, WINDOW_PASSED],
        toActive: [SUSPENDED, WINDOW_PASSED],
      };

      it.each(Object.keys(EXPECTED) as Array<keyof typeof EXPECTED>)(
        '%s is refused for everyone, nothing written',
        async action => {
          const [merchant, admin] = EXPECTED[action];
          for (const [who, expected] of [
            [OWNER, merchant],
            [MANAGER, merchant],
            [ADMIN, admin],
          ] as const) {
            const id = await put(OfferStatus.SUSPENDED, suspendedPassed);
            const before = await stored(id);
            const r = await send(who, id, ACTIONS[action].suffix, ACTIONS[action].body);

            expect({ who: label(who), ...r }).toEqual({ who: label(who), ...expected });
            expect(await stored(id)).toEqual(before);
          }
        },
      );

      it('an administrator may still end it: cancelled, or expired', async () => {
        for (const status of [OfferStatus.CANCELLED, OfferStatus.EXPIRED]) {
          const id = await put(OfferStatus.SUSPENDED, suspendedPassed);
          expect(await send(ADMIN, id, '/status', { status })).toEqual(OK);
          expect((await stored(id))['status']).toBe(status);
        }
      });

      it('an administrator reactivates it: on sale in a new window, counts and slots reset', async () => {
        const id = await put(OfferStatus.SUSPENDED, suspendedPassed);

        expect(await reactivate(ADMIN, id)).toEqual(OK);

        const after = await stored(id);
        expect({
          status: after['status'],
          sold: after['soldQuantity'],
          slotOrders: (after['pickupTimeSlots'] as Array<{ currentOrders: number }>)[0]
            ?.currentOrders,
          open: (after['availableUntil'] as Date).getTime() > Date.now(),
        }).toEqual({ status: OfferStatus.ACTIVE, sold: 0, slotOrders: 0, open: true });
      });

      it('the owner and the manager cannot reactivate it: the suspension is not theirs to lift', async () => {
        for (const who of [OWNER, MANAGER]) {
          const id = await put(OfferStatus.SUSPENDED, suspendedPassed);
          const before = await stored(id);

          expect({ who: label(who), ...(await reactivate(who, id)) }).toEqual({
            who: label(who),
            ...SUSPENDED,
          });
          expect(await stored(id)).toEqual(before);
        }
      });
    });

    it('an expired offer cannot be marked sold out, then given new dates', async () => {
      for (const who of [OWNER, ADMIN]) {
        const id = await put(OfferStatus.EXPIRED, START[OfferStatus.EXPIRED]);
        const r = await send(who, id, '/status', { status: OfferStatus.SOLD_OUT });
        expect({ who: label(who), ...r }).toEqual({ who: label(who), ...WINDOW_PASSED });
        expect((await stored(id))['status']).toBe(OfferStatus.EXPIRED);
      }
    });

    it('an expired offer may still be cancelled', async () => {
      const id = await put(OfferStatus.EXPIRED, START[OfferStatus.EXPIRED]);
      const r = await send(OWNER, id, '/status', { status: OfferStatus.CANCELLED });
      expect(r).toEqual(OK);
      expect((await stored(id))['status']).toBe(OfferStatus.CANCELLED);
    });
  });

  describe('the end of the window', () => {
    it.each([OfferStatus.DRAFT, OfferStatus.ACTIVE, OfferStatus.SOLD_OUT])(
      'cannot move into the past (%s)',
      async status => {
        for (const who of [OWNER, MANAGER, ADMIN]) {
          const id = await put(status);
          const before = await stored(id);
          const r = await send(who, id, '', { availableUntil: inHours(-0.05) });

          expect({ who: label(who), ...r }).toEqual({ who: label(who), ...END_IN_PAST });
          expect(await stored(id)).toEqual(before);
        }
      },
    );

    it('cannot move before the start', async () => {
      const id = await put(OfferStatus.DRAFT);
      const before = await stored(id);
      const r = await send(OWNER, id, '', {
        availableFrom: inHours(3),
        availableUntil: inHours(2),
      });
      expect(r).toEqual({ status: 400, code: 'OFFER_END_BEFORE_START' });
      expect(await stored(id)).toEqual(before);
    });

    it('cannot end at the moment it starts', async () => {
      const id = await put(OfferStatus.DRAFT);
      const before = await stored(id);
      const at = inHours(3);
      const r = await send(OWNER, id, '', { availableFrom: at, availableUntil: at });
      expect(r).toEqual({ status: 400, code: 'OFFER_END_BEFORE_START' });
      expect(await stored(id)).toEqual(before);
    });

    it('cannot end at this very moment: the end must be after now', async () => {
      const id = await put(OfferStatus.ACTIVE);
      const before = await stored(id);
      const now = Date.now() + HOUR_MS;
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      try {
        const r = await send(OWNER, id, '', { availableUntil: new Date(now).toISOString() });
        expect(r).toEqual(END_IN_PAST);
      } finally {
        clock.mockRestore();
      }
      expect(await stored(id)).toEqual(before);
    });

    /** A wall-clock time with no offset, as a form sends it. */
    const wallClock = (instant: number): string => new Date(instant).toISOString().slice(0, 19);
    const sixHoursOn = Math.floor((Date.now() + 6 * HOUR_MS) / 1000) * 1000;

    it('dates with no offset are read in the timezone the update sends', async () => {
      const id = await put(OfferStatus.ACTIVE);
      const r = await send(OWNER, id, '', {
        availableUntil: wallClock(sixHoursOn),
        timezone: 'UTC',
      });
      expect(r).toEqual(OK);
      expect((await stored(id))['availableUntil']).toEqual(new Date(sixHoursOn));
    });

    it('dates with no offset are read in Tunis time (UTC+1) when the timezone is sent empty', async () => {
      const id = await put(OfferStatus.ACTIVE);
      const r = await send(OWNER, id, '', {
        availableUntil: wallClock(sixHoursOn + HOUR_MS),
        timezone: null,
      });
      expect(r).toEqual(OK);
      expect((await stored(id))['availableUntil']).toEqual(new Date(sixHoursOn));
    });

    it('a start moved past the stored end is refused against that end', async () => {
      const id = await put(OfferStatus.DRAFT);
      const before = await stored(id);
      const r = await send(OWNER, id, '', { availableFrom: inHours(5) });
      expect(r).toEqual({ status: 400, code: 'OFFER_END_BEFORE_START' });
      expect(await stored(id)).toEqual(before);
    });

    it('sending back the stored dates is not moving the window, even for an ended offer', async () => {
      const window = START[OfferStatus.EXPIRED] as { availableFrom: Date; availableUntil: Date };
      const id = await put(OfferStatus.EXPIRED, window);
      const r = await send(OWNER, id, '', {
        title: 'Panier archive',
        availableFrom: window.availableFrom.toISOString(),
        availableUntil: window.availableUntil.toISOString(),
      });
      expect(r).toEqual(OK);
      expect((await stored(id))['title']).toBe('Panier archive');
    });

    it('a live offer with no reservation may be extended', async () => {
      const id = await put(OfferStatus.ACTIVE);
      const until = inHours(8);
      const r = await send(MANAGER, id, '', { availableUntil: until });
      expect(r).toEqual(OK);
      expect((await stored(id))['availableUntil']).toEqual(new Date(until));
    });

    it('is checked before any file is uploaded', async () => {
      const id = await put(OfferStatus.ACTIVE);
      const before = await stored(id);
      caller = OWNER;
      const form = new FormData();
      form.append('availableUntil', inHours(-1));
      form.append('images', new Blob([Buffer.from('fake-jpeg')], { type: 'image/jpeg' }), 'a.jpg');
      const res = await fetch(`${base}/offers/${id.toHexString()}`, {
        method: 'PATCH',
        body: form,
      });
      const body = (await res.json()) as Json;

      expect({ status: res.status, code: body['code'] }).toEqual(END_IN_PAST);
      expect(uploadFiles).not.toHaveBeenCalled();
      expect(await stored(id)).toEqual(before);
    });

    it('while customers hold reservations, only an administrator moves it', async () => {
      for (const [who, expected] of [
        [OWNER, HAS_RESERVATIONS],
        [MANAGER, HAS_RESERVATIONS],
        [ADMIN, OK],
      ] as const) {
        const id = await put(OfferStatus.ACTIVE, { reservedQuantity: 2 });
        const r = await send(who, id, '', { availableUntil: inHours(1) });
        expect({ who: label(who), ...r }).toEqual({ who: label(who), ...expected });
        // Reservations are never rewritten by an edit.
        expect((await stored(id))['reservedQuantity']).toBe(2);
      }
    });
  });

  /**
   * Runs `between` after the route has read the offer and decided, and before
   * it writes: the moment a concurrent request lands in production.
   */
  function interleave(between: () => Promise<unknown>): jest.SpyInstance {
    const target = service as unknown as {
      assertMayManage: (...args: unknown[]) => Promise<void>;
    };
    const original = target.assertMayManage.bind(service);
    return jest.spyOn(target, 'assertMayManage').mockImplementationOnce(async (...args) => {
      await original(...args);
      await between();
    });
  }

  describe('a change judged on one state is not written over another', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('a customer reserving between the check and the write stops a merchant edit', async () => {
      for (const who of [OWNER, MANAGER]) {
        const id = await put(OfferStatus.ACTIVE);
        interleave(async () => {
          await service.reserveQuantity(id.toHexString(), 1);
        });

        const r = await send(who, id, '', { title: 'Panier modifie en douce' });

        expect({ who: label(who), ...r }).toEqual({ who: label(who), ...HAS_RESERVATIONS });
        const after = await stored(id);
        expect(after['title']).toBe('Panier du jour');
        expect(after['reservedQuantity']).toBe(1);
      }
    });

    it('an administrator edit still goes through, and leaves the reservation alone', async () => {
      const id = await put(OfferStatus.ACTIVE);
      interleave(async () => {
        await service.reserveQuantity(id.toHexString(), 1);
      });

      const r = await send(ADMIN, id, '', { title: 'Panier corrige par l equipe' });

      expect(r).toEqual(OK);
      const after = await stored(id);
      expect(after['title']).toBe('Panier corrige par l equipe');
      expect(after['reservedQuantity']).toBe(1);
    });

    it('a customer reserving between the check and the write stops an unpublish', async () => {
      const id = await put(OfferStatus.ACTIVE);
      interleave(async () => {
        await service.reserveQuantity(id.toHexString(), 1);
      });

      const r = await send(OWNER, id, '/status', { status: OfferStatus.DRAFT });

      expect(r).toEqual(HAS_RESERVATIONS);
      expect((await stored(id))['status']).toBe(OfferStatus.ACTIVE);
    });

    const expire = (id: Types.ObjectId) => async () => {
      await offerModel.collection.updateOne(
        { _id: id } as never,
        { $set: { availableUntil: new Date(Date.now() - 1000) } } as never,
      );
      await service.updateExpiredOffers();
    };

    it.each([
      ['PATCH /offers/:id/status to draft', '/status', { status: OfferStatus.DRAFT }],
      ['PATCH /offers/:id to draft', '', { status: OfferStatus.DRAFT }],
      ['PATCH /offers/:id with new dates', '', { availableUntil: inHours(6) }],
    ] as const)(
      'the expiry job running between the check and the write wins: %s',
      async (_what, suffix, body) => {
        for (const who of [OWNER, ADMIN]) {
          const id = await put(OfferStatus.ACTIVE);
          interleave(expire(id));

          const r = await send(who, id, suffix, body);

          expect({ who: label(who), ...r }).toEqual({ who: label(who), ...WINDOW_PASSED });
          const after = await stored(id);
          expect(after['status']).toBe(OfferStatus.EXPIRED);
          expect((after['availableUntil'] as Date).getTime()).toBeLessThan(Date.now());
        }
      },
    );

    it('a status change judged on a status that changed meanwhile answers OFFER_CHANGED', async () => {
      const id = await put(OfferStatus.ACTIVE);
      interleave(async () => {
        await offerModel.collection.updateOne(
          { _id: id } as never,
          { $set: { status: OfferStatus.SOLD_OUT } } as never,
        );
      });

      const r = await send(ADMIN, id, '/status', { status: OfferStatus.DRAFT });

      expect(r).toEqual(CHANGED);
      expect((await stored(id))['status']).toBe(OfferStatus.SOLD_OUT);
    });

    it('an edit that does not depend on the status is not refused when the status moves', async () => {
      const id = await put(OfferStatus.ACTIVE);
      interleave(async () => {
        await offerModel.collection.updateOne(
          { _id: id } as never,
          { $set: { status: OfferStatus.SOLD_OUT } } as never,
        );
      });

      const r = await send(ADMIN, id, '', { title: 'Panier renomme' });

      expect(r).toEqual(OK);
      const after = await stored(id);
      expect(after['title']).toBe('Panier renomme');
      expect(after['status']).toBe(OfferStatus.SOLD_OUT);
    });
  });

  describe('documents the schema did not write', () => {
    it('an offer stored without a reserved count is edited, not refused', async () => {
      const id = await put(OfferStatus.ACTIVE);
      await offerModel.collection.updateOne(
        { _id: id } as never,
        { $unset: { reservedQuantity: '' } } as never,
      );
      const r = await send(OWNER, id, '', { title: 'Panier ancien' });
      expect(r).toEqual(OK);
      expect((await stored(id))['title']).toBe('Panier ancien');
    });

    it('an offer stored without a start date is edited, not refused', async () => {
      const id = await put(OfferStatus.ACTIVE);
      await offerModel.collection.updateOne(
        { _id: id } as never,
        { $unset: { availableFrom: '' } } as never,
      );
      const r = await send(OWNER, id, '', { title: 'Panier sans debut' });
      expect(r).toEqual(OK);
      const after = await stored(id);
      expect(after['title']).toBe('Panier sans debut');
      // An edit that sends no dates writes none.
      expect(after).not.toHaveProperty('availableFrom');
    });

    it('an offer whose start was stored as a string is given a new end', async () => {
      const from = new Date(Date.now() - HOUR_MS);
      const id = await put(OfferStatus.ACTIVE, { availableFrom: from.toISOString() });
      const r = await send(OWNER, id, '', { availableUntil: sixHours });
      expect(r).toEqual(OK);
      const after = await stored(id);
      expect(after['availableUntil']).toEqual(new Date(sixHours));
      expect(after['availableFrom']).toEqual(from);
    });

    it('a stored status outside the enum allows no status change', async () => {
      const id = await put('archived' as OfferStatus);
      const r = await send(ADMIN, id, '/status', { status: OfferStatus.DRAFT });
      expect(r).toEqual({ status: 400, code: 'OFFER_STATUS_NOT_ALLOWED' });
      expect((await stored(id))['status']).toBe('archived');
    });
  });

  describe('what a change sets beside what it was asked', () => {
    it('a change that does not put the offer on sale does not publish it', async () => {
      const id = await put(OfferStatus.DRAFT, { isActive: false });

      expect(await send(OWNER, id, '', { title: 'Brouillon corrige' })).toEqual(OK);
      expect(await send(OWNER, id, '/status', { status: OfferStatus.CANCELLED })).toEqual(OK);

      const after = await stored(id);
      expect(after['status']).toBe(OfferStatus.CANCELLED);
      expect(after['isActive']).toBe(false);
      expect(after).not.toHaveProperty('publishedAt');
    });

    it('an offer with every bag sold may still be taken off sale', async () => {
      for (const [suffix, status] of [
        ['/status', OfferStatus.CANCELLED],
        ['', OfferStatus.DRAFT],
      ] as const) {
        const id = await put(OfferStatus.SOLD_OUT, { soldQuantity: 5 });
        const r = await send(OWNER, id, suffix, { status });
        expect({ suffix, ...r }).toEqual({ suffix, ...OK });
        expect((await stored(id))['status']).toBe(status);
      }
    });

    it('a total below the bags already sold is refused, naming how many were', async () => {
      const id = await put(OfferStatus.ACTIVE, { soldQuantity: 3 });
      const before = await stored(id);
      caller = ADMIN;
      const res = await fetch(`${base}/offers/${id.toHexString()}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ totalQuantity: 2 }),
      });
      const body = (await res.json()) as Json;

      expect({ status: res.status, code: body['code'], params: body['params'] }).toEqual({
        status: 400,
        code: 'OFFER_QUANTITY_BELOW_COMMITTED',
        params: { committed: 3 },
      });
      expect(body['message']).toContain('3 bags');
      expect(await stored(id)).toEqual(before);
    });
  });

  /**
   * The cached discovery lists are invalidated by namespace
   * (`CacheService.invalidateNamespace`: a new generation, then a SCAN purge
   * of `<namespace>*`), so the namespace is the whole contract. An empty one
   * is refused: its purge would empty every Redis key, rate limits and queues
   * included.
   */
  describe('what follows a change once it is written', () => {
    const BOTH_LISTS = [['offers:featured:'], ['offers:urgent:']];
    /** Two of five bags sold; its one pickup slot takes two orders, so the total may drop to 2. */
    const SOLD_TWO_OF_FIVE: Json = {
      soldQuantity: 2,
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 2, currentOrders: 0 }],
    };

    it('a status change purges the featured and the urgent lists, and nothing else', async () => {
      const id = await put(OfferStatus.ACTIVE);
      expect(await send(OWNER, id, '/status', { status: OfferStatus.DRAFT })).toEqual(OK);
      expect(invalidateNamespace.mock.calls).toEqual(BOTH_LISTS);
    });

    it('a quantity change that sells the offer out purges both lists', async () => {
      const id = await put(OfferStatus.ACTIVE, SOLD_TWO_OF_FIVE);
      expect(await send(OWNER, id, '', { totalQuantity: 2 })).toEqual(OK);
      expect((await stored(id))['status']).toBe(OfferStatus.SOLD_OUT);
      expect(invalidateNamespace.mock.calls).toEqual(BOTH_LISTS);
    });

    // The cards copy the offer's title, description and prices: an edit that
    // purged nothing showed the old copy until the TTL (up to two minutes).
    it.each<[string, Json]>([
      ['the title', { title: 'Evening pastry bag' }],
      ['the description', { description: 'Croissants and pains au chocolat from today.' }],
      ['the price', { pricing: { originalPrice: 20, discountedPrice: 6 } }],
      ['a total that leaves the offer on sale', { totalQuantity: 4 }],
    ])('an edit of %s purges both lists, once', async (_what, body) => {
      const id = await put(OfferStatus.ACTIVE, SOLD_TWO_OF_FIVE);
      expect(await send(OWNER, id, '', body)).toEqual(OK);
      expect((await stored(id))['status']).toBe(OfferStatus.ACTIVE);
      expect(invalidateNamespace.mock.calls).toEqual(BOTH_LISTS);
    });

    it('an edit that also sets the status purges both lists once, not twice', async () => {
      const id = await put(OfferStatus.ACTIVE);
      expect(await send(OWNER, id, '', { title: 'Renamed', status: OfferStatus.DRAFT })).toEqual(
        OK,
      );
      expect(invalidateNamespace.mock.calls).toEqual(BOTH_LISTS);
    });

    it('a refused edit purges nothing', async () => {
      const id = await put(OfferStatus.ACTIVE, SOLD_TWO_OF_FIVE);
      // Below the two bags already sold.
      expect(await send(OWNER, id, '', { totalQuantity: 1 })).not.toEqual(OK);
      expect(invalidateNamespace).not.toHaveBeenCalled();
    });

    it('the transaction a quantity change runs in ends its session', async () => {
      const client = connection.getClient() as unknown as { s: { activeSessions: Set<unknown> } };
      const id = await put(OfferStatus.ACTIVE, SOLD_TWO_OF_FIVE);
      const open = client.s.activeSessions.size;

      expect(await send(OWNER, id, '', { totalQuantity: 2 })).toEqual(OK);

      expect((await stored(id))['status']).toBe(OfferStatus.SOLD_OUT);
      expect(client.s.activeSessions.size).toBe(open);
    });

    it('a publication counts for the owner streak; a failed streak write is logged, not answered', async () => {
      recordListing.mockRejectedValueOnce(new Error('streak store down'));
      const id = await put(OfferStatus.DRAFT);

      expect(await send(MANAGER, id, '/status', { status: OfferStatus.ACTIVE })).toEqual(OK);

      expect((await stored(id))['status']).toBe(OfferStatus.ACTIVE);
      expect(recordListing.mock.calls).toEqual([[owner.toHexString()]]);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(`merchant ${owner.toHexString()}: Error: streak store down`),
      );
    });
  });

  describe('a comeback is stamped in the write that puts the offer back on sale', () => {
    const comebackOf = async (id: Types.ObjectId): Promise<unknown> =>
      (await stored(id))['comeback'];
    /** Every bag sold; its one slot takes seven orders (the most the new total allows), so the total may rise to 7. */
    const SOLD_OUT_ROOM_FOR_MORE: Json = {
      soldQuantity: 5,
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 7, currentOrders: 5 }],
    };

    it('more bags on a sold-out offer bring it back, stamped once, by stock', async () => {
      const id = await put(OfferStatus.SOLD_OUT, SOLD_OUT_ROOM_FOR_MORE);
      expect(await send(OWNER, id, '', { totalQuantity: 7 })).toEqual(OK);

      expect((await stored(id))['status']).toBe(OfferStatus.ACTIVE);
      expect(await comebackOf(id)).toEqual({ seq: 1, at: expect.any(Date), reason: 'stock' });
    });

    it('more bags on a hidden sold-out offer reopen it without a comeback', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { ...SOLD_OUT_ROOM_FOR_MORE, isActive: false });
      expect(await send(OWNER, id, '', { totalQuantity: 7 })).toEqual(OK);

      expect((await stored(id))['status']).toBe(OfferStatus.ACTIVE);
      expect(await comebackOf(id)).toBeUndefined();
    });

    const PAST_WINDOW: Json = {
      availableFrom: new Date(Date.now() - 5 * HOUR_MS),
      availableUntil: new Date(Date.now() - HOUR_MS),
    };

    it.each([
      ['an EXPIRED offer', 'time', OfferStatus.EXPIRED, PAST_WINDOW],
      ['an ACTIVE offer past its window', 'time', OfferStatus.ACTIVE, PAST_WINDOW],
      [
        'a SOLD_OUT offer past its window',
        'time',
        OfferStatus.SOLD_OUT,
        { ...PAST_WINDOW, soldQuantity: 5 },
      ],
      ['a SOLD_OUT offer inside its window', 'stock', OfferStatus.SOLD_OUT, { soldQuantity: 5 }],
    ] as const)('reactivating %s stamps one comeback, by %s', async (_c, reason, status, extra) => {
      const id = await put(status, extra);
      expect(await reactivate(OWNER, id)).toEqual(OK);
      expect(await comebackOf(id)).toEqual({ seq: 1, at: expect.any(Date), reason });
    });

    it('putting a sold-out offer with bags left back on sale stamps one comeback, by stock', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { soldQuantity: 4 });
      expect(await send(OWNER, id, '/status', { status: OfferStatus.ACTIVE })).toEqual(OK);
      expect(await comebackOf(id)).toEqual({ seq: 1, at: expect.any(Date), reason: 'stock' });
    });

    it('the same through the edit form (a status in PATCH /offers/:id) stamps it once', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { soldQuantity: 4 });
      expect(await send(OWNER, id, '', { status: OfferStatus.ACTIVE })).toEqual(OK);
      expect(await comebackOf(id)).toEqual({ seq: 1, at: expect.any(Date), reason: 'stock' });
    });

    it('a form with a status and more bags on a sold-out offer stamps once', async () => {
      const id = await put(OfferStatus.SOLD_OUT, SOLD_OUT_ROOM_FOR_MORE);
      expect(await send(OWNER, id, '', { status: OfferStatus.ACTIVE, totalQuantity: 7 })).toEqual(
        OK,
      );
      expect(await comebackOf(id)).toEqual({ seq: 1, at: expect.any(Date), reason: 'stock' });
    });

    /**
     * The one write the stock sync would judge by the wrong window: more bags
     * and a new open window on a SOLD_OUT offer whose window ended. The sync
     * sees the document as written (the new window open), so it would call
     * that reopening "stock" where the rule says "time". The status machine
     * never lets it get there: a SOLD_OUT offer past its window is over, and
     * its window does not move (OFFER_WINDOW_PASSED), so nothing is written
     * and no comeback is judged. Pinned, so allowing it later fails here
     * and the stock sync is then given the status and window it was read in.
     */
    it('more bags and a new window on a sold-out offer whose window ended are refused, nothing written', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { ...SOLD_OUT_ROOM_FOR_MORE, ...PAST_WINDOW });
      const before = await stored(id);
      const r = await send(OWNER, id, '', {
        totalQuantity: 7,
        availableFrom: inHours(1),
        availableUntil: inHours(5),
      });
      expect(r).toEqual(WINDOW_PASSED);
      expect(await stored(id)).toEqual(before);
      expect(await comebackOf(id)).toBeUndefined();
    });

    const PUBLISH = { suffix: '/status', body: { status: OfferStatus.ACTIVE } } as const;
    const UNHIDE = { suffix: '/enable', body: {} } as const;

    it.each([
      ['reactivating a CANCELLED offer', OfferStatus.CANCELLED, {}, OWNER, 'reactivate'],
      [
        'an administrator reactivating a SUSPENDED offer past its window',
        OfferStatus.SUSPENDED,
        PAST_WINDOW,
        ADMIN,
        'reactivate',
      ],
      ['undoing a cancel', OfferStatus.CANCELLED, {}, OWNER, PUBLISH],
      ['a first publication', OfferStatus.DRAFT, {}, OWNER, PUBLISH],
      ['un-hiding an offer', OfferStatus.ACTIVE, { isActive: false }, OWNER, UNHIDE],
    ] as const)('%s is not a comeback', async (_c, status, extra, who, write) => {
      const id = await put(status, extra);
      const r =
        write === 'reactivate'
          ? await reactivate(who, id)
          : await send(who, id, write.suffix, write.body);
      expect(r).toEqual(OK);
      expect(await comebackOf(id)).toBeUndefined();
    });
  });

  describe('PATCH /offers/:id/feature and /unfeature answer with the offer as written', () => {
    it.each([
      ['/feature', true],
      ['/unfeature', false],
    ] as const)('%s', async (suffix, featured) => {
      const id = await put(OfferStatus.ACTIVE, { isFeaturedManual: !featured });
      caller = ADMIN;
      const res = await fetch(`${base}/offers/${id.toHexString()}${suffix}`, { method: 'PATCH' });
      const body = (await res.json()) as { data: Json };

      expect(res.status).toBe(200);
      expect(body.data['isFeaturedManual']).toBe(featured);
      expect((await stored(id))['isFeaturedManual']).toBe(featured);
    });
  });

  /**
   * Callers no route reaches: every route validates the id (`@ObjectIdParam`,
   * `@IsMongoId`) and the admin bulk action (`@IsIn`) first, so these guard
   * the service methods themselves.
   */
  describe('the service refuses what its routes never send', () => {
    async function refusal(work: Promise<unknown>): Promise<Json> {
      const err = await work.then(
        () => {
          throw new Error('expected a refusal');
        },
        (e: unknown) => e,
      );
      const http = err as { getStatus: () => number; getResponse: () => Json };
      return { status: http.getStatus(), ...http.getResponse() };
    }

    it('a delete for an id that is not an ObjectId answers INVALID_ID', async () => {
      const r = await refusal(service.remove('not-an-id', owner.toHexString(), UserRole.MERCHANT));
      expect({ status: r['status'], code: r['code'] }).toEqual({ status: 400, code: 'INVALID_ID' });
    });

    it('an admin action outside the list is refused, naming it, and changes nothing', async () => {
      const id = await put(OfferStatus.ACTIVE);
      const before = await stored(id);
      const r = await refusal(
        service.applyAdminOfferAction(id.toHexString(), 'archive' as never, ADMIN.userId),
      );
      expect({ status: r['status'], code: r['code'], params: r['params'] }).toEqual({
        status: 400,
        code: 'UNKNOWN_BULK_ACTION',
        params: { action: 'archive' },
      });
      expect(await stored(id)).toEqual(before);
    });
  });

  describe('reactivation reads the same table', () => {
    /** Whether `PATCH /offers/:id/reactivate` gives an offer in that status a new window. */
    const REACTIVATES: Record<OfferStatus, Reply> = {
      [OfferStatus.DRAFT]: { status: 400, code: 'OFFER_CANNOT_REACTIVATE' },
      [OfferStatus.ACTIVE]: { status: 400, code: 'OFFER_CANNOT_REACTIVATE' },
      [OfferStatus.SOLD_OUT]: OK,
      [OfferStatus.EXPIRED]: OK,
      [OfferStatus.CANCELLED]: OK,
      [OfferStatus.SUSPENDED]: { status: 400, code: 'OFFER_CANNOT_REACTIVATE' },
      // Still in its window: resumed, not reactivated.
      [OfferStatus.PAUSED]: { status: 400, code: 'OFFER_CANNOT_REACTIVATE' },
    };

    it('the table covers every offer status', () => {
      expect(Object.keys(REACTIVATES).sort()).toEqual(Object.values(OfferStatus).sort());
    });

    it.each(Object.values(OfferStatus))('from %s', async from => {
      const id = await put(from, { ...START[from], soldQuantity: 2 });
      const r = await reactivate(OWNER, id);

      expect(r).toEqual(REACTIVATES[from]);
      const after = await stored(id);
      if (r.status === 200) {
        expect({ status: after['status'], soldQuantity: after['soldQuantity'] }).toEqual({
          status: OfferStatus.ACTIVE,
          soldQuantity: 0,
        });
      } else {
        expect({ status: after['status'], soldQuantity: after['soldQuantity'] }).toEqual({
          status: from,
          soldQuantity: 2,
        });
      }
    });

    describe('an offer a daily Surprise Bag made', () => {
      /** Made by its bag for one day: a new window would keep that day's record. */
      const fromBag = (): Json => ({
        listingId: new Types.ObjectId(),
        availabilityDate: '2026-11-30',
      });

      it.each(Object.values(OfferStatus).filter(from => REACTIVATES[from].status === 200))(
        'is never reactivated from %s, by its owner or an administrator',
        async from => {
          const id = await put(from, { ...START[from], soldQuantity: 2, ...fromBag() });
          const before = await stored(id);

          for (const who of [OWNER, ADMIN]) {
            expect({ who: label(who), ...(await reactivate(who, id)) }).toEqual({
              who: label(who),
              status: 400,
              code: 'OFFER_FROM_DAILY_BAG',
            });
          }
          expect(await stored(id)).toEqual(before);
        },
      );

      it('another merchant is told it is not theirs, not where it came from', async () => {
        const id = await put(OfferStatus.EXPIRED, { ...START[OfferStatus.EXPIRED], ...fromBag() });
        const stranger = as(UserRole.MERCHANT, new Types.ObjectId());

        expect(await reactivate(stranger, id)).toEqual({ status: 403, code: 'OFFER_NOT_YOURS' });
      });

      it('an offer with no bag (null) is reactivated as before', async () => {
        const id = await put(OfferStatus.EXPIRED, {
          ...START[OfferStatus.EXPIRED],
          listingId: null,
        });

        expect(await reactivate(OWNER, id)).toEqual(OK);
      });
    });
  });
});
