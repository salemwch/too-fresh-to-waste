/**
 * The price a merchant is charged for a plan, from starting the payment to the
 * webhook that grants it. Over HTTP against a real MongoDB
 * (`test/helpers/location-manager-points.ts`: the owner of Sousse).
 *
 * What changed (owner, 2026-11-05 and 2026-11-17): the grid moved from 15.500
 * / 30.500 TND to 19.900 / 29.900 TND HT a month and 238 / 358 TND HT a year,
 * with TVA 19% added at checkout. The backend and the dashboard each kept a
 * hand-typed copy of the old prices; both now read `@foodwaste/shared`.
 *
 * The charged amounts below are literals, so a wrong table, or a charge that
 * leaves the VAT out, fails here as well as in the table's own spec.
 *
 * Real: SubscriptionController with RolesGuard, the app's validation pipe,
 * filter and envelope; SubscriptionService on the database.
 * Stand-ins: the JWT guard (`x-test-user`), Konnect, events, cache.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/subscription/__tests__/subscription-price
 */
import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection } from 'mongoose';

import {
  createPointsFixture,
  headerAuthGuard,
  httpCall,
  scopeActors,
  seedPoints,
} from '../../../test/helpers/location-manager-points';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { SubscriptionService } from '../services/subscription.service';
import { SubscriptionController } from '../subscription.controller';

const MONGO_URI = requireMongoTestUri();

const establishmentModel = (connection: Connection) =>
  connection.model('Establishment', EstablishmentSchema);

/** The monthly Standard price charged before 2026-11-17, TTC. */
const OLD_STANDARD_MONTHLY = 15_500;

describe('the subscription price, charged and checked - HTTP, real MongoDB', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let establishments: ReturnType<typeof establishmentModel>;

  const f = createPointsFixture();
  const actors = scopeActors(f);

  // beforeEach clears `lastPaymentRef`, so one reference serves every test.
  const initPayment = jest
    .fn()
    .mockResolvedValue({ payUrl: 'https://pay.test/1', paymentRef: 'SUBREF1' });
  const getPaymentDetails = jest.fn();
  const emit = jest.fn().mockResolvedValue(undefined);

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `subscription_price_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishments = establishmentModel(connection);
    const users = connection.model('User', UserSchema);
    await seedPoints(connection, f, { subscriptionStatus: 'trial' });

    const service = Object.create(SubscriptionService.prototype) as SubscriptionService;
    Object.assign(service, {
      establishmentModel: establishments,
      userModel: users,
      konnectService: { initPayment, getPaymentDetails },
      eventBus: { emit },
      cacheService: { del: jest.fn().mockResolvedValue(undefined) },
      logger: new Logger('SubscriptionPriceSpec'),
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [SubscriptionController],
      providers: [{ provide: SubscriptionService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(headerAuthGuard)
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

  beforeEach(async () => {
    initPayment.mockClear();
    getPaymentDetails.mockReset();
    emit.mockClear();
    await establishments.collection.updateOne(
      { _id: f.sousse },
      {
        $set: { subscriptionStatus: 'trial', isActive: true },
        $unset: {
          subscriptionTier: 1,
          subscriptionCycle: 1,
          subscriptionExpiresAt: 1,
          pendingTier: 1,
          pendingCycle: 1,
          pendingAmountMillimes: 1,
          lastPaymentRef: 1,
        },
      },
    );
  });

  const sousse = async (): Promise<Record<string, unknown>> => {
    const doc = await establishments.collection.findOne({ _id: f.sousse });
    return doc as Record<string, unknown>;
  };

  const start = async (tier: string, cycle: string) => {
    const res = await httpCall(base, 'POST', '/subscriptions/initiate', actors.owner, {
      tier,
      cycle,
      establishmentId: f.sousse.toString(),
    });
    expect(res.status).toBe(201);
    return (await sousse())['lastPaymentRef'] as string;
  };

  const konnectCaptured = (amount: number | undefined) => {
    getPaymentDetails.mockResolvedValue({ payment: { status: 'completed', amount } });
  };

  const webhook = async (paymentRef: string) => {
    const res = await httpCall(base, 'POST', '/subscriptions/webhook/konnect', actors.owner, {
      payment_ref: paymentRef,
    });
    expect(res.status).toBe(201);
    expect(res.body['data']).toEqual({ received: true });
  };

  describe.each([
    ['standard', 'monthly', 23_681],
    ['standard', 'yearly', 283_220],
    ['pro', 'monthly', 35_581],
    ['pro', 'yearly', 426_020],
  ])('%s / %s', (tier, cycle, charged) => {
    it(`asks Konnect for ${charged} millimes, the price with TVA, and keeps that amount on the pending payment`, async () => {
      const ref = await start(tier, cycle);

      expect(initPayment).toHaveBeenCalledTimes(1);
      expect(initPayment).toHaveBeenCalledWith(expect.objectContaining({ amount: charged }));
      expect(await sousse()).toMatchObject({
        pendingTier: tier,
        pendingCycle: cycle,
        pendingAmountMillimes: charged,
        lastPaymentRef: ref,
      });
    });

    it('grants the plan when Konnect captured that amount, and clears the pending payment', async () => {
      const ref = await start(tier, cycle);
      konnectCaptured(charged);

      await webhook(ref);

      const after = await sousse();
      expect(after).toMatchObject({
        subscriptionStatus: 'paid',
        subscriptionTier: tier,
        subscriptionCycle: cycle,
      });
      expect(after).not.toHaveProperty('pendingTier');
      expect(after).not.toHaveProperty('pendingCycle');
      expect(after).not.toHaveProperty('pendingAmountMillimes');
      expect(emit).toHaveBeenCalledWith(
        'establishment.subscription.activated',
        expect.objectContaining({ tier, cycle }),
      );
    });
  });

  it.each([
    ['the old price', OLD_STANDARD_MONTHLY],
    ['the price before tax', 19_900],
    ['no amount at all', undefined],
  ])(
    'grants nothing when Konnect captured %s, and keeps the pending payment for reconciliation',
    async (_what, captured) => {
      const ref = await start('standard', 'monthly');
      konnectCaptured(captured);

      await webhook(ref);

      expect(await sousse()).toMatchObject({
        subscriptionStatus: 'trial',
        pendingTier: 'standard',
        pendingCycle: 'monthly',
        pendingAmountMillimes: 23_681,
      });
      expect(emit).not.toHaveBeenCalled();
    },
  );

  describe('a payment started before this release', () => {
    const pendingSince = async (stored?: number) => {
      await establishments.collection.updateOne(
        { _id: f.sousse },
        {
          $set: {
            pendingTier: 'standard',
            pendingCycle: 'monthly',
            lastPaymentRef: 'LEGACYREF',
            ...(stored === undefined ? {} : { pendingAmountMillimes: stored }),
          },
        },
      );
    };

    it('with no amount kept, is checked against the table: the new price grants', async () => {
      await pendingSince();
      konnectCaptured(23_681);

      await webhook('LEGACYREF');

      expect(await sousse()).toMatchObject({ subscriptionStatus: 'paid' });
    });

    it('with no amount kept, an old-price capture grants nothing and stays pending', async () => {
      await pendingSince();
      konnectCaptured(OLD_STANDARD_MONTHLY);

      await webhook('LEGACYREF');

      expect(await sousse()).toMatchObject({
        subscriptionStatus: 'trial',
        pendingTier: 'standard',
        lastPaymentRef: 'LEGACYREF',
      });
    });

    it('started at the old price and kept, is honoured at the price it was started for', async () => {
      await pendingSince(OLD_STANDARD_MONTHLY);
      konnectCaptured(OLD_STANDARD_MONTHLY);

      await webhook('LEGACYREF');

      expect(await sousse()).toMatchObject({ subscriptionStatus: 'paid' });
    });
  });
});
