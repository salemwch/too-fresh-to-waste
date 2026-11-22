/**
 * Season goal versus end date, against a real MongoDB replica set.
 *
 * The cron checked the end date before the goal, so a goal met before the end
 * date but checked after it (a sleeping instance, or the five-minute interval
 * straddling the end) was marked EXPIRED. Swapping the checks alone would have
 * been wrong too: a cycle stays ACTIVE past its end until the cron runs, and
 * bags saved in that window were still counted, so a goal could be met late.
 *
 * These drive the real cycle writes: the progress filter, the guarded expiry,
 * and the cron order. Only the eligibility snapshot, which the ballot opening
 * triggers but these tests do not examine, is replaced.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { CycleStatus } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { SeasonStandingSchema } from '../schemas/season-standing.schema';
import {
  SeasonStandingDraft,
  SeasonStandingDraftSchema,
} from '../schemas/season-standing-draft.schema';
import { SeasonStandingsService } from '../services/season-standings.service';
import { VotingAuditLogSchema } from '../schemas/voting-audit-log.schema';
import { VotingCycleSchema, type VotingCycleDocument } from '../schemas/voting-cycle.schema';
import { VotingCron } from '../voting.cron';
import type { SeasonRolloverService } from '../services/season-rollover.service';
import { VotingService } from '../voting.service';

const MONGO_URI = requireMongoTestUri();
const HOUR_MS = 60 * 60 * 1000;

describe('Season goal and end date - against a real MongoDB replica set', () => {
  let connection: Connection;
  let cycles: Model<VotingCycleDocument>;
  let service: VotingService;
  let cron: VotingCron;
  let cycleNumber = 0;
  let loyalty: Connection['models'][string];

  const cycle = async (fields: {
    progress: number;
    target?: number;
    endsInMs: number;
    startedMsAgo?: number;
  }): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    const now = Date.now();
    cycleNumber += 1;
    await cycles.collection.insertOne({
      _id: id,
      name: `Season ${cycleNumber}`,
      cycleNumber,
      status: CycleStatus.ACTIVE,
      isLive: true,
      cycleStartDate: new Date(now - (fields.startedMsAgo ?? 30 * 24 * HOUR_MS)),
      cycleEndDate: new Date(now + fields.endsInMs),
      seasonBagTarget: fields.target ?? 100,
      seasonBagProgress: fields.progress,
      snapshotReady: false,
      prizes: [],
    } as never);
    return id;
  };

  const read = async (id: Types.ObjectId) => {
    const doc = await cycles.findById(id).lean();
    return doc;
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `season_goal_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    cycles = connection.model(
      'VotingCycle',
      VotingCycleSchema,
    ) as unknown as Model<VotingCycleDocument>;
    await cycles.syncIndexes();
    const auditLogModel = connection.model('VotingAuditLog', VotingAuditLogSchema);
    loyalty = connection.model('LoyaltyAccount', new mongoose.Schema({}, { strict: false }));
    // An expiry freezes the standings: the collections and their indexes
    // exist first (the ranking merges on the unique (cycleId, userId) index).
    const standings = connection.model('SeasonStanding', SeasonStandingSchema);
    const drafts = connection.model(SeasonStandingDraft.name, SeasonStandingDraftSchema);
    const users = connection.model('User', new mongoose.Schema({}, { strict: false }));
    for (const model of [standings, drafts]) {
      await model.createCollection();
      await model.syncIndexes();
    }

    service = Object.create(VotingService.prototype) as VotingService;
    Object.assign(service, {
      cycleModel: cycles,
      auditLogModel,
      loyaltyModel: loyalty,
      seasonStandings: new SeasonStandingsService(
        standings as never,
        loyalty as never,
        cycles as never,
        users as never,
        drafts as never,
      ),
      // The snapshot needs loyalty data these tests do not build.
      createEligibilitySnapshots: jest.fn().mockResolvedValue(0),
    });
    const cronLock = {
      runExclusive: async (_name: string, _ttl: number, fn: () => Promise<void>) => {
        const result = await fn();
        return result;
      },
    } as unknown as CronLockService;
    // Auto mode is season-half-year.integration.spec.ts's subject; off here.
    const rollover = {
      startNextSeasonIfDue: jest.fn().mockResolvedValue(null),
    } as unknown as SeasonRolloverService;
    cron = new VotingCron(cycles, service, cronLock, rollover);
  }, 60_000);

  beforeEach(async () => {
    // One ACTIVE cycle at a time, as the unique isLive index enforces.
    await cycles.deleteMany({});
    await loyalty.deleteMany({});
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  describe('the cron', () => {
    it('opens the ballot for a goal met in time but checked after the end date', async () => {
      const id = await cycle({ progress: 100, endsInMs: -HOUR_MS });

      await cron.checkCommunityGoal();

      expect(await read(id)).toMatchObject({ status: CycleStatus.BALLOT_OPEN });
    });

    it('expires a season that ended short of its goal', async () => {
      const id = await cycle({ progress: 99, endsInMs: -HOUR_MS });

      await cron.checkCommunityGoal();

      expect(await read(id)).toMatchObject({ status: CycleStatus.EXPIRED, isLive: null });
    });

    it('opens the ballot as soon as the goal is met before the end date', async () => {
      const id = await cycle({ progress: 100, endsInMs: HOUR_MS });

      await cron.checkCommunityGoal();

      expect(await read(id)).toMatchObject({ status: CycleStatus.BALLOT_OPEN });
    });

    it('leaves a running season short of its goal alone', async () => {
      const id = await cycle({ progress: 99, endsInMs: HOUR_MS });

      await cron.checkCommunityGoal();

      expect(await read(id)).toMatchObject({ status: CycleStatus.ACTIVE, isLive: true });
    });
  });

  describe('season progress', () => {
    it('counts a bag saved inside the season', async () => {
      const id = await cycle({ progress: 99, endsInMs: HOUR_MS });

      await service.incrementSeasonBagProgress(1, new Date());

      expect(await read(id)).toMatchObject({ seasonBagProgress: 100 });
    });

    it('does not count a bag saved after the end date, so the goal cannot be met late', async () => {
      const id = await cycle({ progress: 99, endsInMs: -HOUR_MS });

      await service.incrementSeasonBagProgress(5, new Date());
      await cron.checkCommunityGoal();

      expect(await read(id)).toMatchObject({ seasonBagProgress: 99, status: CycleStatus.EXPIRED });
    });

    it('counts a bag saved before the end date that is processed after it', async () => {
      const id = await cycle({ progress: 99, endsInMs: -HOUR_MS });

      // The order completed two hours ago; its event was handled only now.
      await service.incrementSeasonBagProgress(1, new Date(Date.now() - 2 * HOUR_MS));
      await cron.checkCommunityGoal();

      expect(await read(id)).toMatchObject({
        seasonBagProgress: 100,
        status: CycleStatus.BALLOT_OPEN,
      });
    });

    it('does not count a bag saved before the season started', async () => {
      const id = await cycle({ progress: 0, endsInMs: HOUR_MS, startedMsAgo: HOUR_MS });

      await service.incrementSeasonBagProgress(1, new Date(Date.now() - 2 * HOUR_MS));

      expect(await read(id)).toMatchObject({ seasonBagProgress: 0 });
    });
  });

  describe('activation', () => {
    it('seeds progress only with bags saved inside the season', async () => {
      const now = Date.now();
      const id = new Types.ObjectId();
      cycleNumber += 1;
      await cycles.collection.insertOne({
        _id: id,
        name: 'Backdated season',
        cycleNumber,
        status: CycleStatus.DRAFT,
        cycleStartDate: new Date(now - 10 * 24 * HOUR_MS),
        // Still ahead: a draft whose end has passed is refused activation.
        cycleEndDate: new Date(now + 2 * 24 * HOUR_MS),
        seasonBagTarget: 100,
        seasonBagProgress: 0,
        prizes: [],
      } as never);
      const bag = (msAgo: number, bagCount: number) => ({
        orderId: new Types.ObjectId(),
        bagCount,
        createdAt: new Date(now - msAgo),
      });
      await loyalty.collection.insertOne({
        userId: new Types.ObjectId(),
        pointsHistory: [
          bag(5 * 24 * HOUR_MS, 3), // inside the season
          bag(-HOUR_MS, 40), // dated after now: not saved yet
          bag(20 * 24 * HOUR_MS, 7), // before it started
        ],
      });

      await service.activateCycle(id.toHexString(), new Types.ObjectId().toHexString());

      expect(await read(id)).toMatchObject({ seasonBagProgress: 3 });
    });
  });

  describe('expiry', () => {
    it('refuses to expire a cycle whose goal is met, whatever the caller read', async () => {
      // The caller read progress 99; a last in-season bag landed before the write.
      const id = await cycle({ progress: 100, endsInMs: -HOUR_MS });

      const expired = await service.expireCycle(id.toHexString());

      expect(expired).toBeNull();
      expect(await read(id)).toMatchObject({ status: CycleStatus.ACTIVE });
    });

    it('expires a season stored before the target existed, against the default target', async () => {
      const id = await cycle({ progress: 10, endsInMs: -HOUR_MS });
      await cycles.collection.updateOne({ _id: id }, { $unset: { seasonBagTarget: '' } });

      await cron.checkCommunityGoal();

      expect(await read(id)).toMatchObject({ status: CycleStatus.EXPIRED });
    });

    it('expires a cycle short of its goal', async () => {
      const id = await cycle({ progress: 10, endsInMs: -HOUR_MS });

      const expired = await service.expireCycle(id.toHexString());

      expect(expired).toMatchObject({ status: CycleStatus.EXPIRED });
    });
  });
});
