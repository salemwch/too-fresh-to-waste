/**
 * Muting one offer (owner ruling R3, 2026-10-31), over real HTTP against a
 * real MongoDB replica set: `PUT /favorites/:id` with
 * `{ preferences: { pushNotifications: false } }` stops the favourite-back
 * pushes about that offer only. The favourite stays saved, and the mute is
 * neither an opt-out nor a favourite removal in the push's outcomes or the
 * daily stats; a push it stops ends `skipped: offer_muted`.
 *
 * The outcome listener is wired through the real event emitter, and a second
 * person removing their favourite through the same route is the control: it
 * is recorded, so a mute that were recorded would be seen too.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/notifications/engine/messages/favorite-back/__tests__/offer-mute
 */
import { type CanActivate, type DynamicModule, type INestApplication } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  type EngineHarness,
  engineHarness,
  oid,
  type Sendable,
} from '../../../../../../test/helpers/notification-engine-harness';
import { requireMongoTestUri } from '../../../../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../../../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../../../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../../../../common/filters/all-exceptions.filter';
import { UserThrottlerGuard } from '../../../../../common/guards/user-throttler.guard';
import { TransformInterceptor } from '../../../../../common/interceptors/transFormInterceptor';
import { EventBusService } from '../../../../../common/services/event-bus/event-bus.service';
import { SentryService } from '../../../../../common/services/sentry.service';
import {
  Establishment,
  EstablishmentSchema,
} from '../../../../../establishments/schemas/establishment.schema';
import { FavoritesController } from '../../../../../favorites/favorites.controller';
import { FavoritesService } from '../../../../../favorites/favorites.service';
import {
  FavoriteList,
  FavoriteListSchema,
} from '../../../../../favorites/schemas/favorite-list.schema';
import { Favorite, FavoriteSchema } from '../../../../../favorites/schemas/favorite.schema';
import { Offer, OfferSchema } from '../../../../../offers/schemas/offer.schema';
import { NotificationStatsService } from '../../../../outcomes/notification-stats.service';
import { OutcomeListener } from '../../../../outcomes/outcome.listener';
import { OutcomeRecorder } from '../../../../outcomes/outcome-recorder';
import {
  NotificationSend,
  NotificationSendSchema,
} from '../../../../schemas/notification-send.schema';
import {
  NotificationStat,
  NotificationStatSchema,
} from '../../../../schemas/notification-stat.schema';
import { tunisDayOf } from '../../../ledger/send-ledger';

import type { TokenMessage } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mockFcmSend }) }));

type Json = Record<string, unknown>;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The latest 08:30 or 21:30 in Tunis (UTC+1, no daylight saving) at least a
 * minute before `now`: outside the default quiet hours (22:00 to 08:00), and
 * at most 11 hours back, so a route call made now falls in the outcomes' 24
 * hour window of a push sent then (the route stamps its own clock).
 */
const lastAwakeBefore = (now: Date): Date => {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const latest = [-DAY, 0]
    .flatMap(day => [midnight + day + 7.5 * HOUR, midnight + day + 20.5 * HOUR])
    .filter(at => at <= now.getTime() - MINUTE);
  return new Date(Math.max(...latest));
};

const OUTCOME_FIELDS = [
  'openedAt',
  'purchasedAt',
  'purchaseKind',
  'orderId',
  'optOutAt',
  'optOutKind',
  'osPermissionRevokedAt',
  'favoriteRemovedAt',
];

describe('muting one offer (real MongoDB, HTTP)', () => {
  const dbName = `offer_mute_${Date.now()}`;
  let h: EngineHarness;
  /** Undefined when the set-up failed before it started. */
  let app: INestApplication | undefined;
  let base: string;
  /** The signed-in user of the next request. */
  let caller = '';

  const signedIn: CanActivate = {
    canActivate: ctx => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { userId: caller, email: 'u@test.tn', role: 'consumer' };
      return true;
    },
  };

  beforeAll(async () => {
    h = await engineHarness(dbName);
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(requireMongoTestUri(), { dbName }),
        MongooseModule.forFeature([
          { name: Favorite.name, schema: FavoriteSchema },
          { name: FavoriteList.name, schema: FavoriteListSchema },
          { name: Offer.name, schema: OfferSchema },
          { name: Establishment.name, schema: EstablishmentSchema },
          { name: NotificationSend.name, schema: NotificationSendSchema },
          { name: NotificationStat.name, schema: NotificationStatSchema },
        ]),
        EventEmitterModule.forRoot() as DynamicModule,
      ],
      controllers: [FavoritesController],
      providers: [
        FavoritesService,
        EventBusService,
        OutcomeListener,
        OutcomeRecorder,
        NotificationStatsService,
        { provide: SentryService, useValue: { captureException: jest.fn() } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      // The outcome listener's other collaborators (orders, payments) play no
      // part in a favourite's events: whatever they are, a stand-in.
      .useMocker(() => ({}))
      .compile();
    const started = moduleRef.createNestApplication({ logger: false });
    started.useGlobalFilters(new AllExceptionsFilter());
    started.useGlobalInterceptors(new TransformInterceptor());
    started.useGlobalPipes(createAppValidationPipe());
    await started.listen(0, '127.0.0.1');
    app = started;
    base = await started.getUrl();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await h.close();
  });

  beforeEach(async () => {
    await h.reset();
    mockFcmSend.mockReset();
    mockFcmSend.mockResolvedValue('msg');
  });

  const put = async (userId: string, favouriteId: string, body: Json): Promise<number> => {
    caller = userId;
    const res = await fetch(`${base}/favorites/${favouriteId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    await res.arrayBuffer();
    return res.status;
  };
  const favouriteOf = async (s: Pick<Sendable, 'userId' | 'offerId'>): Promise<Json> => {
    const found = await h
      .col('favorites')
      .findOne({ userId: oid(s.userId), itemId: oid(s.offerId) });
    if (found === null) {
      throw new Error('No favourite');
    }
    return found as Json;
  };
  const outcomeOf = async (sendId: string): Promise<Json> => {
    const row = await h.row(sendId);
    return Object.fromEntries(
      OUTCOME_FIELDS.filter(f => row[f] !== undefined).map(f => [f, row[f]]),
    );
  };
  /** Polls until the in-process listener has written, or fails after 5 s. */
  const until = async (done: () => Promise<boolean>): Promise<void> => {
    for (let tries = 0; tries < 100; tries += 1) {
      if (await done()) {
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('The listener never wrote');
  };

  it('keeps the favourite, records nothing on the push, and moves no opt-out or removal counter', async () => {
    const at = lastAwakeBefore(new Date());
    // The person who mutes, and a control who removes their favourite.
    const muter = await h.sendable(at);
    const remover = await h.saver(muter.offerId, at);
    const muterSend = await h.planned(muter, at);
    const removerSend = await h.planned({ ...muter, userId: remover }, at);
    await expect(h.engine.process(muterSend, at)).resolves.toEqual({ status: 'sent' });
    await expect(h.engine.process(removerSend, at)).resolves.toEqual({ status: 'sent' });
    const before = (await h.stats.read(tunisDayOf(at), tunisDayOf(at))).total.counts;

    const muted = await favouriteOf(muter);
    await expect(
      put(muter.userId, String(muted['_id']), { preferences: { pushNotifications: false } }),
    ).resolves.toBe(200);
    const removed = await favouriteOf({ userId: remover, offerId: muter.offerId });
    await expect(put(remover, String(removed['_id']), { isActive: false })).resolves.toBe(200);
    // The counter, not the send's mark: the recorder marks the send first and
    // counts after, so a read between the two saw the count not moved yet,
    // and the late count landed in the next test's numbers.
    await until(
      async () =>
        (await h.stats.read(tunisDayOf(at), tunisDayOf(at))).total.counts.favoriteRemoved ===
        before.favoriteRemoved + 1,
    );
    expect((await outcomeOf(removerSend))['favoriteRemovedAt']).toBeInstanceOf(Date);

    expect(await favouriteOf(muter)).toMatchObject({
      isActive: true,
      preferences: expect.objectContaining({ pushNotifications: false }),
    });
    expect(await outcomeOf(muterSend)).toEqual({});
    const after = (await h.stats.read(tunisDayOf(at), tunisDayOf(at))).total.counts;
    // Only the control's removal moved anything.
    expect(after).toEqual({ ...before, favoriteRemoved: before.favoriteRemoved + 1 });
    expect(after).toMatchObject({ optOutConsentRevoked: 0, optOutPushDisabled: 0 });
  });

  it('a push the mute stops ends offer_muted, counted as that skip and never as an opt-out', async () => {
    const at = lastAwakeBefore(new Date());
    const s = await h.sendable(at);
    const sendId = await h.planned(s, at);
    const favourite = await favouriteOf(s);

    await expect(
      put(s.userId, String(favourite['_id']), { preferences: { pushNotifications: false } }),
    ).resolves.toBe(200);

    await expect(h.engine.process(sendId, at)).resolves.toEqual({
      status: 'skipped',
      reason: 'offer_muted',
    });
    expect(await h.row(sendId)).toMatchObject({ status: 'skipped', reason: 'offer_muted' });
    expect(await outcomeOf(sendId)).toEqual({});
    const counts = (await h.stats.read(tunisDayOf(at), tunisDayOf(at))).total.counts;
    expect(counts.skipped).toEqual({ offer_muted: 1 });
    expect(counts).toMatchObject({
      sent: 0,
      optOutConsentRevoked: 0,
      optOutPushDisabled: 0,
      favoriteRemoved: 0,
    });
    expect(mockFcmSend).not.toHaveBeenCalled();
  });

  it('mutes only that offer: the same person still hears about another saved offer', async () => {
    const at = lastAwakeBefore(new Date());
    const muted = await h.sendable(at);
    const other = await h.sendable(at);
    // The muter also saved the other offer.
    await h.col('favorites').insertOne({
      userId: oid(muted.userId),
      type: 'offer',
      itemId: oid(other.offerId),
      isActive: true,
      preferences: { pushNotifications: true },
    });
    const favourite = await favouriteOf(muted);
    await expect(
      put(muted.userId, String(favourite['_id']), { preferences: { pushNotifications: false } }),
    ).resolves.toBe(200);

    const stopped = await h.planned(muted, at);
    const kept = await h.planned({ ...muted, offerId: other.offerId }, at);

    await expect(h.engine.process(stopped, at)).resolves.toEqual({
      status: 'skipped',
      reason: 'offer_muted',
    });
    await expect(h.engine.process(kept, at)).resolves.toEqual({ status: 'sent' });
  });
});
