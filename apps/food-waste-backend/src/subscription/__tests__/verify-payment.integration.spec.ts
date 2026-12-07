/**
 * `GET /subscriptions/verify?paymentRef=`, the web success page's check after
 * Konnect sends the merchant back, over HTTP against a real MongoDB.
 *
 * What was wrong (query-parameter-sanitization, step 3):
 * - the reference went unchecked into `${apiUrl}/payments/${paymentRef}`,
 *   sent with our API key, before any lookup: `../x` reached other Konnect
 *   paths;
 * - any merchant got the establishment id of any merchant's payment.
 *
 * Now the reference is letters, digits, `-` and `_` (1-64), refused with a
 * translated 400 before Konnect is asked, and the establishment id comes back
 * only to its owner. `success` still means "Konnect says completed", which is
 * all the web page reads.
 *
 * Real: SubscriptionController with RolesGuard, the app's validation pipe,
 * filter and envelope, SubscriptionService.handlePaymentCallback on the
 * database. Stand-ins: the JWT guard (`x-test-user`), Konnect.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/subscription/__tests__/verify-payment
 */
import { UserRole } from '@foodwaste/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Types } from 'mongoose';

import { asUser, headerAuthGuard, httpCall } from '../../../test/helpers/location-manager-points';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { applyExpressSettings } from '../../common/utils/express-settings.util';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import type { KonnectPaymentDetails } from '../services/konnect.service';
import { SubscriptionService } from '../services/subscription.service';
import { SubscriptionController } from '../subscription.controller';

const MONGO_URI = requireMongoTestUri();

const completed = (status: string): KonnectPaymentDetails => ({
  payment: { id: 'p', amount: 29_000, status },
});

describe('GET /subscriptions/verify (HTTP, real MongoDB)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;

  const ownerA = new Types.ObjectId();
  const ownerB = new Types.ObjectId();
  const shopA = new Types.ObjectId();
  const shopB = new Types.ObjectId();
  const REF_A = '6a7cc8351442e84477d1aea1';
  const REF_B = 'stub-29000-a3f9c1d0e7b2';
  const merchantA = asUser(ownerA, UserRole.MERCHANT);
  const merchantB = asUser(ownerB, UserRole.MERCHANT);
  const getPaymentDetails = jest.fn<Promise<KonnectPaymentDetails>, [string]>();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `subscription_verify_payment_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    await establishmentModel.collection.insertMany([
      { _id: shopA, ownerId: ownerA, name: 'Shop A', lastPaymentRef: REF_A },
      { _id: shopB, ownerId: ownerB, name: 'Shop B', lastPaymentRef: REF_B },
    ]);

    const service = Object.create(SubscriptionService.prototype) as SubscriptionService;
    Object.assign(service, { establishmentModel, konnectService: { getPaymentDetails } });

    const moduleRef = await Test.createTestingModule({
      controllers: [SubscriptionController],
      providers: [{ provide: SubscriptionService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(headerAuthGuard)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    applyExpressSettings(app.getHttpAdapter().getInstance());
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

  beforeEach(() => {
    getPaymentDetails.mockReset();
    getPaymentDetails.mockResolvedValue(completed('completed'));
  });

  it.each([
    ['A, a Konnect reference', () => merchantA, REF_A, shopA],
    ['B, a stub reference', () => merchantB, REF_B, shopB],
  ])('the owner (%s) gets success and their establishment id', async (_who, user, ref, shop) => {
    const res = await httpCall(base, 'GET', `/subscriptions/verify?paymentRef=${ref}`, user());

    expect(res.status).toBe(200);
    expect(res.body['data']).toEqual({ success: true, establishmentId: shop.toString() });
    expect(getPaymentDetails).toHaveBeenCalledWith(ref);
  });

  it("another merchant verifying A's payment learns only what Konnect says, not A's shop", async () => {
    const res = await httpCall(base, 'GET', `/subscriptions/verify?paymentRef=${REF_A}`, merchantB);

    expect(res.status).toBe(200);
    expect(res.body['data']).toEqual({ success: true });
    expect(res.text).not.toContain(shopA.toString());
  });

  it.each(['pending', 'failed', 'expired'])(
    'a payment Konnect calls %s is not a success, even for its owner',
    async status => {
      getPaymentDetails.mockResolvedValue(completed(status));

      const res = await httpCall(
        base,
        'GET',
        `/subscriptions/verify?paymentRef=${REF_A}`,
        merchantA,
      );

      expect(res.status).toBe(200);
      expect(res.body['data']).toEqual({ success: false });
    },
  );

  it.each([
    ['a path traversal', '../x'],
    ['an encoded path traversal', '..%2Fx'],
    ['a dot segment', '..'],
    ['a slash', 'a%2Fb'],
    ['a query of its own', 'a%3Fb%3D1'],
    ['a space', 'a%20b'],
    ['an empty value', ''],
    ['65 characters', 'a'.repeat(65)],
    ['a repeated key', `${REF_A}&paymentRef=${REF_A}`],
    ['an operator-looking key', `${REF_A}&paymentRef[$ne]=x`],
  ])('refuses %s with a 400, before asking Konnect', async (_label, query) => {
    const res = await httpCall(base, 'GET', `/subscriptions/verify?paymentRef=${query}`, merchantA);

    expect(res.status).toBe(400);
    expect(res.body['code']).toBe('VALIDATION_FAILED');
    expect(getPaymentDetails).not.toHaveBeenCalled();
  });

  it('refuses a missing reference with a 400, before asking Konnect', async () => {
    const res = await httpCall(base, 'GET', '/subscriptions/verify', merchantA);

    expect(res.status).toBe(400);
    expect(res.body['errors']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'paymentRef', code: 'VALIDATION_REQUIRED' }),
      ]),
    );
    expect(getPaymentDetails).not.toHaveBeenCalled();
  });

  it('accepts 64 characters, the longest reference', async () => {
    const res = await httpCall(
      base,
      'GET',
      `/subscriptions/verify?paymentRef=${'a'.repeat(64)}`,
      merchantA,
    );

    expect(res.status).toBe(200);
    expect(res.body['data']).toEqual({ success: true });
  });
});
