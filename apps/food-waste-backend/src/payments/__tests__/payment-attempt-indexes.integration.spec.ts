/**
 * Reconciliation's payment-attempt query uses an index (real replica set).
 *
 * It runs every five minutes, also while online payment is switched off, so
 * an idle run must cost one index probe rather than a scan of every attempt
 * ever made. The query below is the one in PaymentReconciliationTask.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { type Connection, type Model } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { PaymentAttempt, PaymentAttemptSchema } from '../schemas/payment-attempt.schema';

const MONGO_URI = requireMongoTestUri();

interface PlanStage {
  stage?: string;
  indexName?: string;
  inputStage?: PlanStage;
  inputStages?: PlanStage[];
}

/** Every stage of a winning plan, depth first. */
const stagesOf = (plan: PlanStage | undefined): PlanStage[] =>
  plan ? [plan, ...stagesOf(plan.inputStage), ...(plan.inputStages ?? []).flatMap(stagesOf)] : [];

describe('PaymentAttempt indexes (real replica set)', () => {
  let connection: Connection;
  let attempts: Model<unknown>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI, { dbName: `payment_attempt_indexes_${Date.now()}` })
      .asPromise();
    attempts = connection.model(
      PaymentAttempt.name,
      PaymentAttemptSchema,
    ) as unknown as Model<unknown>;
    await attempts.syncIndexes();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it('answers the reconciliation query from an index, not a collection scan', async () => {
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);

    const explained = (await attempts
      .find({ status: { $in: ['pending', 'processing'] }, createdAt: { $lt: fiveMinutesAgo } })
      .limit(50)
      .explain('queryPlanner')) as unknown as { queryPlanner: { winningPlan: PlanStage } };

    const stages = stagesOf(explained.queryPlanner.winningPlan);
    expect(stages.map(s => s.stage)).not.toContain('COLLSCAN');
    expect(stages.find(s => s.stage === 'IXSCAN')?.indexName).toBe('status_1_createdAt_1');
  });
});
