/**
 * The location manager of a point sees its money (owner decision
 * 2026-11-05: an LM may see their point's money but not pay): the wallet and
 * the commission statement of their assigned point, never another point's,
 * and nothing without an assignment. Over HTTP against a real MongoDB
 * (`test/helpers/location-manager-points.ts`: one owner with Sousse and
 * Monastir, another owner with Nabeul).
 *
 * What was wrong: `GET /payments/my-wallet`, `/my-commission` and
 * `/my-commission/:establishmentId` were MERCHANT only, so the manager of a
 * point got 403 on its own figures.
 *
 * Real: PaymentController with RolesGuard, the app's validation pipe, filter
 * and envelope; PaymentService and MerchantCommissionService on the
 * database. Stand-ins: the JWT guard (`x-test-user`), the Konnect and sales
 * services (not on these routes).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/payments/__tests__/location-manager-payment-scope
 */
import { UserRole } from '@foodwaste/shared';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  createPointsFixture,
  accountAuthGuard,
  asUser,
  asAccount,
  createStaleAssignmentFixture,
  headerAuthGuard,
  httpCall,
  scopeActors,
  seedPoints,
  seedStaleAssignments,
} from '../../../test/helpers/location-manager-points';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { MerchantSalesService } from '../../merchant-sales/merchant-sales.service';
import { PaymentController } from '../payments.controller';
import { PaymentService } from '../payments.service';
import {
  CommissionLedgerSchema,
  type CommissionLedgerDocument,
} from '../schemas/commission-ledger.schema';
import {
  MerchantWalletSchema,
  type MerchantWalletDocument,
} from '../schemas/merchant-wallet.schema';
import { PaymentSchema, type PaymentDocument } from '../schemas/payment.schema';
import { KonnectOrderService } from '../services/konnect-order.service';
import { CommissionService } from '../services/commission.service';
import { MerchantCommissionService } from '../services/merchant-commission.service';

const MONGO_URI = requireMongoTestUri();

describe("a location manager sees their own point's money - HTTP, real MongoDB", () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;

  const f = createPointsFixture();
  const actors = scopeActors(f);
  const lapsed = createStaleAssignmentFixture();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `location_manager_payment_scope_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    const paymentModel = connection.model(
      'Payment',
      PaymentSchema,
    ) as unknown as Model<PaymentDocument>;
    const walletModel = connection.model(
      'MerchantWallet',
      MerchantWalletSchema,
    ) as unknown as Model<MerchantWalletDocument>;
    const ledgerModel = connection.model(
      'CommissionLedger',
      CommissionLedgerSchema,
    ) as unknown as Model<CommissionLedgerDocument>;

    await seedPoints(connection, f);
    await seedStaleAssignments(connection, f, lapsed);
    const due = { sousse: 7, monastir: 3, nabeul: 5 };
    for (const [point, amount] of [
      [f.sousse, due.sousse],
      [f.monastir, due.monastir],
      [f.nabeul, due.nabeul],
    ] as const) {
      await establishmentModel.collection.updateOne(
        { _id: point },
        { $set: { commissionDue: amount } },
      );
    }
    await walletModel.collection.insertMany([
      {
        establishmentId: f.sousse,
        merchantId: f.owner,
        availableBalance: 40,
        pendingBalance: 4,
        currency: 'TND',
      },
      {
        establishmentId: f.monastir,
        merchantId: f.owner,
        availableBalance: 60,
        pendingBalance: 6,
        currency: 'TND',
      },
      {
        establishmentId: f.nabeul,
        merchantId: f.otherOwner,
        availableBalance: 99,
        pendingBalance: 9,
        currency: 'TND',
      },
    ]);

    const moduleRef = await Test.createTestingModule({
      controllers: [PaymentController],
      providers: [
        {
          provide: PaymentService,
          useValue: new PaymentService(paymentModel, walletModel, new RegexSecurityUtil()),
        },
        {
          provide: MerchantCommissionService,
          useValue: new MerchantCommissionService(
            establishmentModel,
            ledgerModel,
            // Model unset: only `roundsActive` reads it, and this spec is about scope.
            new CommissionService(
              establishmentModel,
              ledgerModel,
              {} as never,
              {} as never,
              { get: () => undefined } as never,
            ),
          ),
        },
        { provide: KonnectOrderService, useValue: {} },
        { provide: MerchantSalesService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(accountAuthGuard(connection))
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

  type Expect = number | 'refused';

  /**
   * Per actor: the commission due and the available wallet balance each
   * route answers, or `refused` for a 403.
   */
  const ROWS: Array<{
    name: string;
    user: string;
    commissionOfSousse: Expect;
    commission: Expect;
    wallet: Expect;
    walletOfSousse: Expect;
  }> = [
    {
      name: 'the manager of Sousse',
      user: actors.ownPointManager,
      commissionOfSousse: 7,
      commission: 7,
      wallet: 40,
      walletOfSousse: 40,
    },
    {
      name: 'the manager of Monastir (same owner): their point only',
      user: actors.otherPointManager,
      commissionOfSousse: 'refused',
      commission: 3,
      wallet: 60,
      walletOfSousse: 'refused',
    },
    {
      name: 'an unassigned manager',
      user: actors.unassignedManager,
      commissionOfSousse: 'refused',
      commission: 'refused',
      wallet: 'refused',
      walletOfSousse: 'refused',
    },
    {
      name: 'the owner: both points',
      user: actors.owner,
      commissionOfSousse: 7,
      commission: 10,
      wallet: 100,
      walletOfSousse: 40,
    },
    {
      // Unchanged: their own wallets at Sousse, of which there are none.
      name: 'another merchant',
      user: actors.otherMerchant,
      commissionOfSousse: 'refused',
      commission: 0,
      wallet: 0,
      walletOfSousse: 0,
    },
    {
      name: 'an admin (not a role of these routes)',
      user: actors.admin,
      commissionOfSousse: 'refused',
      commission: 'refused',
      wallet: 'refused',
      walletOfSousse: 'refused',
    },
  ];

  const check = async (path: string, user: string, expected: Expect, field: string) => {
    const res = await httpCall(base, 'GET', path, user);
    if (expected === 'refused') {
      expect(res.status).toBe(403);
      expect(res.text).not.toMatch(/commissionDue|availableBalance/);
      return;
    }
    expect(res.status).toBe(200);
    expect((res.body['data'] as Record<string, unknown>)[field]).toBe(expected);
  };

  describe.each(ROWS)('as $name', row => {
    it('GET /payments/my-commission/:establishmentId for Sousse', async () => {
      await check(
        `/payments/my-commission/${f.sousse}`,
        row.user,
        row.commissionOfSousse,
        'commissionDue',
      );
    });

    it('GET /payments/my-commission', async () => {
      await check('/payments/my-commission', row.user, row.commission, 'commissionDue');
    });

    it('GET /payments/my-wallet', async () => {
      await check('/payments/my-wallet', row.user, row.wallet, 'availableBalance');
    });

    it('GET /payments/my-wallet?establishmentId=Sousse', async () => {
      await check(
        `/payments/my-wallet?establishmentId=${f.sousse}`,
        row.user,
        row.walletOfSousse,
        'availableBalance',
      );
    });
  });

  /**
   * One payment, opened by id. `PaymentService.findById` admitted its customer
   * and its `merchantId` only, so the manager of the point it was paid at got
   * 403 on their own point's payment. Scoped like the money routes: the
   * manager of that point, never another point's, never without one.
   */
  describe('GET /payments/:id of a payment taken at Sousse', () => {
    const customer = new Types.ObjectId();
    const atSousse = new Types.ObjectId();

    beforeAll(async () => {
      await connection.collection('users').insertOne({
        _id: customer,
        role: 'consumer',
        firstName: 'Amel',
        email: 'amel@test.tn',
      });
      await connection.collection('payments').insertOne({
        _id: atSousse,
        transactionId: `t-${atSousse.toString()}`,
        merchantTransactionId: `m-${atSousse.toString()}`,
        orderId: new Types.ObjectId(),
        customerId: customer,
        establishmentId: f.sousse,
        merchantId: f.owner,
        paymentMethod: 'cash',
        amount: 12,
        status: 'held',
      });
    });

    it.each([
      ['the manager of Sousse', () => actors.ownPointManager, 200],
      ['the owner', () => actors.owner, 200],
      ['its customer', () => asUser(customer, UserRole.CONSUMER), 200],
      ['an admin', () => actors.admin, 200],
      ['the manager of Monastir (same owner)', () => actors.otherPointManager, 403],
      ['an unassigned manager', () => actors.unassignedManager, 403],
      ['another merchant', () => actors.otherMerchant, 403],
      [
        'a merchant whose account still names Sousse',
        () => asUser(f.otherMerchant, UserRole.MERCHANT, f.sousse),
        403,
      ],
    ])('%s', async (_who, user, expected) => {
      const res = await httpCall(base, 'GET', `/payments/${atSousse.toString()}`, user());

      expect(res.status).toBe(expected);
      if (expected === 200) {
        expect((res.body['data'] as Record<string, unknown>)['amount']).toBe(12);
      } else {
        expect(res.body['code']).toBe('ACCESS_DENIED');
        expect(res.text).not.toContain('transactionId');
      }
    });
  });

  /**
   * Resolved from the user row on every request (`accountAuthGuard`, the
   * JwtStrategy path): the manager of a closed point, or of one moved to
   * another company, has no point and sees no money; a paused point is still
   * theirs.
   */
  describe('a manager whose assignment no longer holds', () => {
    it.each([
      ['a closed point', lapsed.closedPointManager],
      ['a point moved to another company (Nabeul)', lapsed.movedPointManager],
    ])('the manager of %s is refused their wallet and commission', async (_label, manager) => {
      for (const path of ['/payments/my-wallet', '/payments/my-commission']) {
        const res = await httpCall(base, 'GET', path, asAccount(manager));

        expect([res.status, res.body['code']]).toEqual([403, 'ESTABLISHMENT_NOT_YOURS']);
        expect(res.text).not.toMatch(/commissionDue|availableBalance/);
      }
    });

    it('the manager of a paused point still reads its wallet', async () => {
      const res = await httpCall(
        base,
        'GET',
        '/payments/my-wallet',
        asAccount(lapsed.pausedPointManager),
      );

      expect(res.status).toBe(200);
      expect((res.body['data'] as Record<string, unknown>)['availableBalance']).toBe(0);
    });
  });
});

/**
 * An id is 24 hex characters in either case: the route pipe lets the
 * uppercase spelling through, and the scope compared raw text, so the manager
 * naming their own point in uppercase was refused.
 */
describe('a point named in uppercase - HTTP, real MongoDB', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  const f = createPointsFixture();
  const actors = scopeActors(f);
  const SOUSSE = f.sousse.toHexString().toUpperCase();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `location_manager_payment_upper_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    const paymentModel = connection.model(
      'Payment',
      PaymentSchema,
    ) as unknown as Model<PaymentDocument>;
    const walletModel = connection.model(
      'MerchantWallet',
      MerchantWalletSchema,
    ) as unknown as Model<MerchantWalletDocument>;
    const ledgerModel = connection.model(
      'CommissionLedger',
      CommissionLedgerSchema,
    ) as unknown as Model<CommissionLedgerDocument>;
    await seedPoints(connection, f, { commissionDue: 7 });
    await walletModel.collection.insertOne({
      establishmentId: f.sousse,
      merchantId: f.owner,
      availableBalance: 40,
      pendingBalance: 4,
      currency: 'TND',
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [PaymentController],
      providers: [
        {
          provide: PaymentService,
          useValue: new PaymentService(paymentModel, walletModel, new RegexSecurityUtil()),
        },
        {
          provide: MerchantCommissionService,
          useValue: new MerchantCommissionService(
            establishmentModel,
            ledgerModel,
            // Model unset: only `roundsActive` reads it, and this spec is about scope.
            new CommissionService(
              establishmentModel,
              ledgerModel,
              {} as never,
              {} as never,
              { get: () => undefined } as never,
            ),
          ),
        },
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
    ['GET /payments/my-wallet?establishmentId=', `/payments/my-wallet?establishmentId=${SOUSSE}`],
    ['GET /payments/my-commission/:establishmentId', `/payments/my-commission/${SOUSSE}`],
  ])('%s: the manager of Sousse reads Sousse named in uppercase', async (_name, path) => {
    const res = await httpCall(base, 'GET', path, actors.ownPointManager);

    expect(res.status).toBe(200);
    const data = res.body['data'] as Record<string, unknown>;
    expect(data['availableBalance'] ?? data['commissionDue']).toBe(
      path.includes('wallet') ? 40 : 7,
    );
  });

  it.each([
    ['GET /payments/my-wallet?establishmentId=', `/payments/my-wallet?establishmentId=${SOUSSE}`],
    ['GET /payments/my-commission/:establishmentId', `/payments/my-commission/${SOUSSE}`],
  ])('%s: the manager of Monastir naming Sousse in uppercase is refused', async (_n, path) => {
    const res = await httpCall(base, 'GET', path, actors.otherPointManager);

    expect([res.status, res.body['code']]).toEqual([403, 'ESTABLISHMENT_NOT_YOURS']);
    expect(res.text).not.toMatch(/commissionDue|availableBalance/);
  });
});
