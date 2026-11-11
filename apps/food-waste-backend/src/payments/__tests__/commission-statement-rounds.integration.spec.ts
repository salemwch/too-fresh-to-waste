/**
 * The store's commission statement with a collection round open, over HTTP
 * against a real MongoDB, for each caller that reads it: the owner (one
 * location, and all locations) and a location manager (their point).
 *
 * - `commissionCollecting`: the open round, per location clamped to what that
 *   location owes, summed.
 * - `commissionWaiting`: per location `max(due, 0) - collecting`, summed, so
 *   a location in credit never makes another location's wait negative.
 *   `commissionDue` stays the net total.
 * - `roundsActive`: the commission model is in force now
 *   (`CommissionService.isModelActiveAt`), so the card can hide the round rule.
 *
 * Every 200 body is held to the published contract (`openapi.json`).
 * Spec: `.claude/work/driver-settlement-rounds-and-reports.md` (review fix 6).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/payments/__tests__/commission-statement-rounds
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model } from 'mongoose';

import { assertResponseContract } from '../../../test/helpers/api-contract';
import {
  accountAuthGuard,
  createPointsFixture,
  httpCall,
  scopeActors,
  seedPoints,
} from '../../../test/helpers/location-manager-points';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { MerchantSalesService } from '../../merchant-sales/merchant-sales.service';
import { SETTLEMENT_THRESHOLD } from '../../orders/utils/order-pricing.util';
import { PaymentController } from '../payments.controller';
import { PaymentService } from '../payments.service';
import {
  CommissionLedgerSchema,
  type CommissionLedgerDocument,
} from '../schemas/commission-ledger.schema';
import { CommissionService } from '../services/commission.service';
import { KonnectOrderService } from '../services/konnect-order.service';
import { MerchantCommissionService } from '../services/merchant-commission.service';

const MONGO_URI = requireMongoTestUri();

type Statement = Record<string, unknown>;

describe('the commission statement with a round open - HTTP, real MongoDB', () => {
  let connection: Connection;
  let establishmentModel: Model<EstablishmentDocument>;
  let app: INestApplication;
  let base: string;
  /** COMMISSION_MODEL_EFFECTIVE_AT as ConfigService returns it (undefined: unset). */
  let cutoff: string | undefined;

  const f = createPointsFixture();
  const actors = scopeActors(f);

  /** Sets a point's balance and its stored round. */
  const setBalance = async (
    point: typeof f.sousse,
    commissionDue: number,
    commissionCollecting?: number,
  ): Promise<void> => {
    await establishmentModel.collection.updateOne(
      { _id: point },
      commissionCollecting === undefined
        ? { $set: { commissionDue }, $unset: { commissionCollecting: '' } }
        : { $set: { commissionDue, commissionCollecting } },
    );
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `commission_statement_rounds_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    const ledgerModel = connection.model(
      'CommissionLedger',
      CommissionLedgerSchema,
    ) as unknown as Model<CommissionLedgerDocument>;
    await seedPoints(connection, f);

    // Only the cutoff is read on this path; the statement writes nothing.
    const commission = new CommissionService(
      establishmentModel,
      ledgerModel,
      {} as never,
      {} as never,
      {
        get: (key: string) => (key === 'COMMISSION_MODEL_EFFECTIVE_AT' ? cutoff : undefined),
      } as never,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [PaymentController],
      providers: [
        {
          provide: MerchantCommissionService,
          useValue: new MerchantCommissionService(establishmentModel, ledgerModel, commission),
        },
        { provide: PaymentService, useValue: {} },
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

  beforeEach(async () => {
    cutoff = '2026-01-01T00:00:00+01:00';
    // The owner's example: 5.70 owed, a round of 5.70 opened, a 2.00 order
    // collected 2.00 of it and accrued 0.38 that waits.
    await setBalance(f.sousse, 4.08, 3.7);
    await setBalance(f.monastir, 0, 0);
  });

  const statement = async (path: string, user: string): Promise<Statement> => {
    const res = await httpCall(base, 'GET', path, user);
    expect(res.status).toBe(200);
    assertResponseContract({ method: 'GET', path, status: res.status, body: res.body });
    return res.body['data'] as Statement;
  };

  const rounds = (s: Statement) => ({
    commissionDue: s['commissionDue'],
    commissionCollecting: s['commissionCollecting'],
    commissionWaiting: s['commissionWaiting'],
    settlementThreshold: s['settlementThreshold'],
    roundsActive: s['roundsActive'],
  });

  const OPEN_ROUND = {
    commissionDue: 4.08,
    commissionCollecting: 3.7,
    commissionWaiting: 0.38,
    settlementThreshold: SETTLEMENT_THRESHOLD,
    roundsActive: true,
  };

  it.each([
    ['the owner, one location', `/payments/my-commission/${f.sousse.toString()}`, 'owner'],
    ['the owner, all locations', '/payments/my-commission', 'owner'],
    ["Sousse's location manager", '/payments/my-commission', 'ownPointManager'],
    [
      "Sousse's location manager, naming Sousse",
      `/payments/my-commission/${f.sousse.toString()}`,
      'ownPointManager',
    ],
  ] as const)('%s sees what is collected now and what waits', async (_label, path, actor) => {
    const s = await statement(path, actors[actor]);

    expect(rounds(s)).toEqual(OPEN_ROUND);
  });

  it('a round stored above the balance is shown at the balance', async () => {
    await setBalance(f.sousse, 2.28, 9);

    const s = await statement('/payments/my-commission', actors.ownPointManager);

    expect([s['commissionCollecting'], s['commissionWaiting']]).toEqual([2.28, 0]);
  });

  it('a balance stored before the round field existed is all waiting', async () => {
    await setBalance(f.sousse, 5.7);

    const s = await statement(`/payments/my-commission/${f.sousse.toString()}`, actors.owner);

    expect([s['commissionCollecting'], s['commissionWaiting']]).toEqual([0, 5.7]);
  });

  describe('one location in credit', () => {
    beforeEach(async () => {
      await setBalance(f.monastir, -2, 1);
    });

    it('all locations: the wait is never negative, the balance stays net', async () => {
      const s = await statement('/payments/my-commission', actors.owner);

      expect(rounds(s)).toEqual({
        ...OPEN_ROUND,
        // 4.08 - 2: the credit lowers what is owed in total...
        commissionDue: 2.08,
        // ...but it is not collected, and nothing of Sousse waits less for it.
        commissionCollecting: 3.7,
        commissionWaiting: 0.38,
      });
    });

    it("the credit location's own statement: nothing collected, nothing waiting", async () => {
      const s = await statement('/payments/my-commission', actors.otherPointManager);

      expect(rounds(s)).toEqual({
        ...OPEN_ROUND,
        commissionDue: -2,
        commissionCollecting: 0,
        commissionWaiting: 0,
      });
    });
  });

  describe('roundsActive', () => {
    it.each<[string, string | undefined]>([
      ['the model is not configured', undefined],
      ['the model starts later', '2999-01-01T00:00:00+01:00'],
    ])('is false when %s', async (_label, at) => {
      cutoff = at;

      const s = await statement('/payments/my-commission', actors.owner);

      expect(s['roundsActive']).toBe(false);
    });
  });
});
