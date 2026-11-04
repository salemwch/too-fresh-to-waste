/**
 * The location manager of a point reads its subscription status (owner
 * decision 2026-11-05: a pure read), never another point's, and never pays:
 * initiating or verifying a subscription payment stays the owner's. Over
 * HTTP against a real MongoDB (`test/helpers/location-manager-points.ts`:
 * one owner with Sousse and Monastir, another owner with Nabeul).
 *
 * What was wrong: `GET /subscriptions/status` was MERCHANT only, so the
 * manager of a point could not tell whether it may still publish offers.
 *
 * Real: SubscriptionController with RolesGuard, the app's validation pipe,
 * filter and envelope; SubscriptionService.getStatus on the database.
 * Stand-ins: the JWT guard (`x-test-user`), Konnect, events, cache.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/subscription/__tests__/location-manager-subscription-status
 */
import type { INestApplication } from '@nestjs/common';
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
import { SubscriptionService } from '../services/subscription.service';
import { SubscriptionController } from '../subscription.controller';

const MONGO_URI = requireMongoTestUri();

describe("a location manager reads their own point's subscription - HTTP, real MongoDB", () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;

  const f = createPointsFixture();
  const actors = scopeActors(f);
  const initiatePayment = jest.fn();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `location_manager_subscription_status_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    await seedPoints(connection, f, { subscriptionStatus: 'trial', subscriptionTier: 'standard' });
    await establishmentModel.collection.updateOne(
      { _id: f.sousse },
      { $set: { subscriptionStatus: 'paid', subscriptionTier: 'pro' } },
    );

    const service = Object.create(SubscriptionService.prototype) as SubscriptionService;
    Object.assign(service, { establishmentModel });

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
    Object.assign(service, { initiatePayment });
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  const SOUSSE = { subscriptionStatus: 'paid', subscriptionTier: 'pro' };
  const MONASTIR = { subscriptionStatus: 'trial', subscriptionTier: 'standard' };

  describe.each([
    ['the manager of Sousse', actors.ownPointManager, '', 200, SOUSSE],
    [
      'the manager of Sousse, naming Sousse',
      actors.ownPointManager,
      `?establishmentId=${f.sousse}`,
      200,
      SOUSSE,
    ],
    ['the manager of Monastir: their own point', actors.otherPointManager, '', 200, MONASTIR],
    [
      'the manager of Monastir, naming Sousse',
      actors.otherPointManager,
      `?establishmentId=${f.sousse}`,
      403,
      null,
    ],
    ['an unassigned manager', actors.unassignedManager, '', 403, null],
    ['the owner, naming Sousse', actors.owner, `?establishmentId=${f.sousse}`, 200, SOUSSE],
    // Unchanged: a merchant's lookup is among their own shops, so Sousse is not found.
    [
      'another merchant, naming Sousse',
      actors.otherMerchant,
      `?establishmentId=${f.sousse}`,
      404,
      null,
    ],
    ['an admin (not a role of this route)', actors.admin, '', 403, null],
  ])('GET /subscriptions/status as %s', (_who, user, query, expected, status) => {
    it(status ? 'answers that point' : 'is refused and reveals nothing', async () => {
      const res = await httpCall(base, 'GET', `/subscriptions/status${query}`, user);

      expect(res.status).toBe(expected);
      if (status) {
        expect(res.body['data']).toMatchObject(status);
      } else {
        expect(res.text).not.toContain('subscriptionTier');
      }
    });
  });

  it.each([
    [
      'POST /subscriptions/initiate',
      'POST',
      '/subscriptions/initiate',
      { tier: 'pro', cycle: 'monthly' },
    ],
    ['GET /subscriptions/verify', 'GET', '/subscriptions/verify?paymentRef=abc', undefined],
  ] as const)(
    "%s stays the owner's: the manager of Sousse is refused",
    async (_r, method, path, body) => {
      const res = await httpCall(base, method, path, actors.ownPointManager, body);

      expect(res.status).toBe(403);
      expect(initiatePayment).not.toHaveBeenCalled();
    },
  );
});
