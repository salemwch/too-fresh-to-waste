/**
 * `GET /admin/commission/merchants?sortBy=&sortOrder=` over HTTP against a
 * real MongoDB.
 *
 * Before: `sortBy` was typed `CommissionSortKey` and checked by nothing at
 * run time, so any text became the `$sort` field (`$where` made MongoDB fail
 * the aggregation: 500), and any `sortOrder` other than `asc` read as `desc`.
 * Now both come from one list each and anything else is a 400.
 *
 * Real: CommissionManagementController, CommissionManagementService, both
 * models. Stubbed: the auth guards (an admin).
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local <this file>
 */

import { UserRole } from '@foodwaste/shared';
import { type CanActivate, type ExecutionContext, type INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import {
  Establishment,
  type EstablishmentDocument,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import {
  CommissionLedger,
  CommissionLedgerSchema,
  CommissionLedgerType,
} from '../../payments/schemas/commission-ledger.schema';
import { CommissionManagementController } from '../controllers/commission-management.controller';
import {
  COMMISSION_SORT_KEYS,
  CommissionManagementService,
} from '../services/commission-management.service';

type Json = Record<string, unknown>;

describe('commission merchant list sort keys (HTTP, real MongoDB)', () => {
  let app: INestApplication;
  let base: string;
  let connection: Connection;

  const admin: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      ctx.switchToHttp().getRequest<{ user?: unknown }>().user = {
        userId: new Types.ObjectId().toHexString(),
        email: 'admin@test.tn',
        role: UserRole.ADMIN,
      };
      return true;
    },
  };

  const small = new Types.ObjectId();
  const large = new Types.ObjectId();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(requireMongoTestUri(), {
          dbName: `commission_sort_query_${process.pid}_${Date.now()}`,
        }),
        MongooseModule.forFeature([
          { name: Establishment.name, schema: EstablishmentSchema },
          { name: CommissionLedger.name, schema: CommissionLedgerSchema },
        ]),
      ],
      controllers: [CommissionManagementController],
      providers: [CommissionManagementService],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(admin)
      .overrideGuard(RolesGuard)
      .useValue(admin)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    connection = moduleRef.get<Connection>(getConnectionToken());

    const shops = moduleRef.get<Model<EstablishmentDocument>>(getModelToken(Establishment.name));
    const ledger = moduleRef.get<Model<unknown>>(getModelToken(CommissionLedger.name));
    const ownerId = new Types.ObjectId();
    await shops.collection.insertMany([
      { _id: small, name: 'Small', ownerId, address: { city: 'Tunis' }, commissionDue: 1 },
      { _id: large, name: 'Large', ownerId, address: { city: 'Tunis' }, commissionDue: 9 },
    ]);
    const accrual = (establishmentId: Types.ObjectId, amount: number) => ({
      establishmentId,
      merchantId: ownerId,
      orderId: new Types.ObjectId(),
      type: CommissionLedgerType.ACCRUAL,
      amount,
      balanceDelta: amount,
      balanceAfter: amount,
      orderSubtotal: amount * 10,
      currency: 'TND',
    });
    await ledger.insertMany([accrual(small, 1), accrual(large, 9)]);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await app.close();
  });

  const get = async (query: string): Promise<{ status: number; body: Json }> => {
    const res = await fetch(`${base}/admin/commission/merchants${query}`);
    return { status: res.status, body: (await res.json()) as Json };
  };

  const names = (body: Json): string[] =>
    (body['data'] as Array<{ establishmentName: string }>).map(row => row.establishmentName);

  it('sorts by commission due, largest first, by default', async () => {
    const { status, body } = await get('');

    expect(status).toBe(200);
    expect(names(body)).toEqual(['Large', 'Small']);
  });

  it.each(COMMISSION_SORT_KEYS.map(key => [key]))('accepts sortBy=%s', async key => {
    const { status } = await get(`?sortBy=${key}`);

    expect(status).toBe(200);
  });

  it('reverses the order for sortOrder=asc', async () => {
    const { body } = await get('?sortBy=gmv&sortOrder=asc');

    expect(names(body)).toEqual(['Small', 'Large']);
  });

  it.each([
    ['sortBy=%24where'],
    ['sortBy=establishmentName'],
    ['sortBy=gmv&sortBy=accrued'],
    ['sortOrder=up'],
    ['sortOrder=asc&sortOrder=desc'],
  ])('refuses %s with 400 VALIDATION_ENUM, never 500', async query => {
    const { status, body } = await get(`?${query}`);

    expect(status).toBe(400);
    expect(body).toMatchObject({ code: 'VALIDATION_ENUM' });
  });

  it('refuses a malformed page size and caps a large one', async () => {
    expect((await get('?limit=0')).body).toMatchObject({ code: 'INVALID_PAGINATION' });
    const capped = await get('?limit=1000');
    expect(capped.status).toBe(200);
    expect(capped.body['meta']).toMatchObject({ limit: 100 });
  });
});
