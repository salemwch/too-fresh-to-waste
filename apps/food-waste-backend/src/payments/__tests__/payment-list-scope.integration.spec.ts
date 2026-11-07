/**
 * Whose payments a list returns, against a real MongoDB replica set.
 *
 * `GET /payments/my-consumer-payments` hands `PaymentService.findAllCursor`
 * the caller's id and role CONSUMER. The service scoped only a MERCHANT, so a
 * consumer received every payment on the platform: other people's amounts,
 * establishments and transaction ids (found 2026-11-05). The role scope is now
 * applied after every filter, so no query parameter can widen it either.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local src/payments/__tests__/payment-list-scope.integration.spec.ts
 */

import { UserRole } from '@foodwaste/shared';
import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { asUser, headerAuthGuard, httpCall } from '../../../test/helpers/location-manager-points';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { MerchantSalesService } from '../../merchant-sales/merchant-sales.service';
import type { PaymentQueryDto } from '../dto/payment-query.dto';
import { PaymentController } from '../payments.controller';
import { PaymentService } from '../payments.service';
import {
  MerchantWalletSchema,
  type MerchantWalletDocument,
} from '../schemas/merchant-wallet.schema';
import { PaymentSchema, type PaymentDocument } from '../schemas/payment.schema';
import { KonnectOrderService } from '../services/konnect-order.service';
import { MerchantCommissionService } from '../services/merchant-commission.service';

const MONGO_URI = requireMongoTestUri();

describe('PaymentService.findAllCursor - whose payments a list returns', () => {
  let connection: Connection;
  let paymentModel: Model<PaymentDocument>;
  let service: PaymentService;

  const customerA = new Types.ObjectId();
  const customerB = new Types.ObjectId();
  const merchantA = new Types.ObjectId();
  const merchantB = new Types.ObjectId();
  let paymentOf: Record<'aAtA' | 'aAtB' | 'bAtA' | 'bAtB', string>;

  let seeded = 0;
  const insertPayment = async (
    customerId: Types.ObjectId,
    merchantId: Types.ObjectId,
    establishmentId = new Types.ObjectId(),
  ) => {
    const _id = new Types.ObjectId();
    // A distinct second each: the cursor compares createdAt alone, so rows in
    // the same millisecond would hide each other and blur what is being tested.
    const createdAt = new Date(Date.UTC(2026, 10, 4, 12, 0, seeded++));
    await paymentModel.collection.insertOne({
      _id,
      transactionId: `t-${_id.toString()}`,
      merchantTransactionId: `m-${_id.toString()}`,
      orderId: new Types.ObjectId(),
      customerId,
      establishmentId,
      merchantId,
      paymentMethod: 'cash',
      amount: 12,
      status: 'held',
      createdAt,
      updatedAt: createdAt,
    } as never);
    return _id.toString();
  };

  const idsFor = async (
    role: UserRole,
    userId: string,
    filters: PaymentQueryDto = {},
  ): Promise<string[]> => {
    const ids: string[] = [];
    let after: string | undefined;
    // Every page, so a scope bug cannot hide past the first ten rows.
    for (;;) {
      const page = await service.findAllCursor(10, after, filters, userId, role);
      ids.push(...page.payments.map(p => String(p._id)));
      if (!page.nextCursor) {
        return ids;
      }
      after = page.nextCursor;
    }
  };

  beforeAll(async () => {
    connection = await mongoose.createConnection(MONGO_URI).asPromise();
    // Same casts as refund-wallet-reversal: each schema's inferred document
    // type and its *Document type differ only in Mongoose generics, and the
    // list path under test never touches the wallet model.
    paymentModel = connection.model(
      'PaymentListScope',
      PaymentSchema,
    ) as unknown as Model<PaymentDocument>;
    const walletModel = connection.model(
      'PaymentListScopeWallet',
      MerchantWalletSchema,
    ) as unknown as Model<MerchantWalletDocument>;
    service = new PaymentService(paymentModel, walletModel, new RegexSecurityUtil());
    await paymentModel.deleteMany({});

    paymentOf = {
      aAtA: await insertPayment(customerA, merchantA),
      aAtB: await insertPayment(customerA, merchantB),
      bAtA: await insertPayment(customerB, merchantA),
      bAtB: await insertPayment(customerB, merchantB),
    };
  });

  afterAll(async () => {
    await paymentModel.deleteMany({});
    await connection.close();
  });

  it("a consumer lists their own payments and nobody else's", async () => {
    const ids = await idsFor(UserRole.CONSUMER, customerA.toString());

    expect(ids.sort()).toEqual([paymentOf.aAtA, paymentOf.aAtB].sort());
  });

  it.each([
    ['customerId', () => customerB.toString()],
    ['merchantId', () => merchantB.toString()],
  ])('a consumer cannot widen the list with a %s filter', async (field, value) => {
    const ids = await idsFor(UserRole.CONSUMER, customerA.toString(), { [field]: value() });

    expect(ids).not.toContain(paymentOf.bAtA);
    expect(ids).not.toContain(paymentOf.bAtB);
  });

  it("a merchant lists their own shops' payments, and a merchantId filter cannot move them", async () => {
    expect((await idsFor(UserRole.MERCHANT, merchantA.toString())).sort()).toEqual(
      [paymentOf.aAtA, paymentOf.bAtA].sort(),
    );

    const filtered = await idsFor(UserRole.MERCHANT, merchantA.toString(), {
      merchantId: merchantB.toString(),
    });
    expect(filtered).not.toContain(paymentOf.aAtB);
    expect(filtered).not.toContain(paymentOf.bAtB);
  });

  it('an admin lists every payment', async () => {
    const ids = await idsFor(UserRole.ADMIN, new Types.ObjectId().toString());

    expect(ids).toEqual(expect.arrayContaining(Object.values(paymentOf)));
  });

  it.each([
    ['customerId', () => customerB.toString(), () => [paymentOf.bAtA, paymentOf.bAtB]],
    ['merchantId', () => merchantB.toString(), () => [paymentOf.aAtB, paymentOf.bAtB]],
  ])("an admin's %s filter finds that person's payments", async (field, value, expected) => {
    const ids = await idsFor(UserRole.ADMIN, new Types.ObjectId().toString(), {
      [field]: value(),
    });

    expect(ids.sort()).toEqual(expected().sort());
  });

  it.each([UserRole.DRIVER, UserRole.MODERATOR, UserRole.LOCATION_MANAGER])(
    'a %s gets no list at all, never everything',
    async role => {
      await expect(idsFor(role, new Types.ObjectId().toString())).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    },
  );

  it('a consumer or merchant call without an id is refused, never unscoped', async () => {
    await expect(
      service.findAllCursor(10, undefined, {}, undefined, UserRole.CONSUMER),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.findAllCursor(10, undefined, {}, undefined, UserRole.MERCHANT),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  // Last: it adds payments of its own, which the exact lists above must not see.
  it("an admin's establishmentId filter finds that point's payments only", async () => {
    const point = new Types.ObjectId();
    const atPoint = [
      await insertPayment(new Types.ObjectId(), merchantA, point),
      await insertPayment(new Types.ObjectId(), merchantB, point),
    ];

    const ids = await idsFor(UserRole.ADMIN, new Types.ObjectId().toString(), {
      establishmentId: point.toString(),
    });

    expect(ids.sort()).toEqual(atPoint.sort());
  });
});

/**
 * The list's query is validated before it reaches the service: a malformed
 * id answers 400 in the caller's language, never a 500 from a cast.
 */
describe('GET /payments/my-consumer-payments - HTTP, real MongoDB', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  const consumer = asUser(new Types.ObjectId(), UserRole.CONSUMER);

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `payment_list_http_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const paymentModel = connection.model(
      'Payment',
      PaymentSchema,
    ) as unknown as Model<PaymentDocument>;
    const walletModel = connection.model(
      'MerchantWallet',
      MerchantWalletSchema,
    ) as unknown as Model<MerchantWalletDocument>;
    const moduleRef = await Test.createTestingModule({
      controllers: [PaymentController],
      providers: [
        {
          provide: PaymentService,
          useValue: new PaymentService(paymentModel, walletModel, new RegexSecurityUtil()),
        },
        { provide: MerchantCommissionService, useValue: {} },
        { provide: KonnectOrderService, useValue: {} },
        { provide: MerchantSalesService, useValue: {} },
      ],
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

  it.each([
    ['customerId', 'not-an-id'],
    ['customerId', 'abcdefghijkl'],
    ['merchantId', '123'],
    ['establishmentId', 'x'.repeat(24)],
  ])('a malformed %s (%s) answers 400', async (field, value) => {
    const res = await httpCall(
      base,
      'GET',
      `/payments/my-consumer-payments?${field}=${value}`,
      consumer,
    );

    expect([res.status, res.body['code']]).toEqual([400, 'VALIDATION_FAILED']);
  });

  it("a well-formed customerId answers 200 with the caller's own list", async () => {
    const res = await httpCall(
      base,
      'GET',
      `/payments/my-consumer-payments?customerId=${new Types.ObjectId().toString()}`,
      consumer,
    );

    expect(res.status).toBe(200);
    expect(res.body['data']).toEqual([]);
  });
});
