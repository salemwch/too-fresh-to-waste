/**
 * GET /community-goal/stats never creates a record (owner, 2026-11-14: a GET
 * never writes). With no active goal stored, the public route answers the
 * default goal, and the goal is created by the first bag counted, the write
 * that already created one when none was active. Real: the controller,
 * MonthlyBagGoalService and its collection on a replica set, every 2xx body
 * held to `packages/shared/openapi.json`.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/community-goal/__tests__/community-goal-stats-read-only
 */
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { type Connection, type Model } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { WebSocketService } from '../../websocket/websocket.service';
import { MonthlyBagGoalController } from '../community-goal.controller';
import { MonthlyBagGoalService } from '../community-goal.service';
import {
  MonthlyBagGoal,
  MonthlyBagGoalSchema,
  MonthlyGoalStatus,
  type MonthlyBagGoalDocument,
} from '../schemas/community-bag-goal.schema';

import type { INestApplication } from '@nestjs/common';

type Json = Record<string, unknown>;

describe('GET /community-goal/stats writes nothing (HTTP, real MongoDB)', () => {
  let app: INestApplication;
  let base: string;
  let connection: Connection;
  let goals: Model<MonthlyBagGoalDocument>;
  let service: MonthlyBagGoalService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(requireMongoTestUri(), {
          dbName: `community_goal_read_only_${process.pid}_${Date.now()}`,
        }),
        MongooseModule.forFeature([{ name: MonthlyBagGoal.name, schema: MonthlyBagGoalSchema }]),
      ],
      controllers: [MonthlyBagGoalController],
      providers: [
        MonthlyBagGoalService,
        { provide: WebSocketService, useValue: { sendToRoom: jest.fn() } },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    connection = moduleRef.get<Connection>(getConnectionToken());
    goals = moduleRef.get<Model<MonthlyBagGoalDocument>>(getModelToken(MonthlyBagGoal.name));
    service = moduleRef.get(MonthlyBagGoalService);
    await goals.syncIndexes();
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await app.close();
  });

  beforeEach(async () => {
    await goals.deleteMany({});
  });

  const read = async (): Promise<Json> => {
    const res = await fetch(`${base}/community-goal/stats`);
    await assertFetchContract('GET', '/community-goal/stats', res.clone());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Json };
    return body.data;
  };

  it('no goal stored: answers the default goal, twice, and stores none', async () => {
    const first = await read();
    await read();

    expect(first).toMatchObject({
      currentCount: 0,
      targetCount: 8000,
      progressPercentage: 0,
      remaining: 8000,
      cycleNumber: 1,
      status: MonthlyGoalStatus.ACTIVE,
      participantCount: 0,
    });
    expect(await goals.countDocuments()).toBe(0);
  });

  it('a goal that is no longer active is not shown and not replaced by a read', async () => {
    await goals.create({
      currentCount: 8000,
      targetCount: 8000,
      cycleNumber: 4,
      status: MonthlyGoalStatus.COMPLETED,
    });

    const stats = await read();

    expect(stats).toMatchObject({ currentCount: 0, cycleNumber: 1 });
    expect(await goals.countDocuments()).toBe(1);
  });

  it('the active goal stored is answered as it is, and nothing is written', async () => {
    await goals.create({
      currentCount: 2000,
      targetCount: 8000,
      cycleNumber: 3,
      status: MonthlyGoalStatus.ACTIVE,
    });
    const before = await goals.find().lean();

    const stats = await read();

    expect(stats).toMatchObject({
      currentCount: 2000,
      targetCount: 8000,
      progressPercentage: 25,
      remaining: 6000,
      cycleNumber: 3,
    });
    expect(await goals.find().lean()).toEqual(before);
  });

  it('the first bag counted creates the goal, and the read then answers it', async () => {
    await service.incrementBagCount(2);

    expect(await goals.countDocuments({ status: MonthlyGoalStatus.ACTIVE })).toBe(1);
    expect(await read()).toMatchObject({ currentCount: 2, targetCount: 8000, cycleNumber: 1 });
  });
});
