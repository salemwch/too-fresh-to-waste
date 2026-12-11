import {
  ACTIVE_POOL_PER_GOAL_INDEX,
  DonationPoolSchema,
  DonationPoolStatus,
} from '../schemas/donation-pool.schema';

/**
 * Regression cover for the duplicate-ACTIVE-pool race, per goal.
 *
 * `initializeDefaultPool()` once ran in the service constructor, and the
 * backend runs PM2 in cluster mode, so it executed once per worker,
 * simultaneously: four workers, four ACTIVE pools inside 600 ms on a real
 * boot. Today each goal has its own ACTIVE pool (owner, 2026-12-11), and the
 * write that finds a goal with none opens it; two such writes still race. A
 * second ACTIVE pool of one goal breaks the invariant every credit depends on:
 * the credit matches "the goal's ACTIVE pool" and lands on an arbitrary one.
 *
 * The guard has to live in the database. So what is asserted here is the index
 * declaration itself; its behaviour against a real replica set (two openers,
 * one pool, both credits in it) is donation-pool-rounds.integration.spec.ts.
 */
describe('donation pool opening race', () => {
  const indexes = DonationPoolSchema.indexes();

  const uniqueActiveIndex = indexes.find(
    ([, options]) => options?.name === ACTIVE_POOL_PER_GOAL_INDEX,
  );

  it('declares a unique index restricting ACTIVE pools to one per goal', () => {
    expect(uniqueActiveIndex).toBeDefined();

    const [fields, options] = uniqueActiveIndex as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];

    expect(fields).toEqual({ activeGoalCategory: 1 });
    expect(options['unique']).toBe(true);
  });

  it('scopes the constraint to active, non-archived pools only', () => {
    const [, options] = uniqueActiveIndex as [unknown, Record<string, unknown>];

    // Without the partial filter a goal could hold one pool in all - its
    // FUNDED rounds accumulate, so funding a second round would be impossible.
    expect(options['partialFilterExpression']).toEqual({
      status: DonationPoolStatus.ACTIVE,
      isArchived: false,
    });
  });

  it('does not combine sparse with partialFilterExpression', () => {
    const [, options] = uniqueActiveIndex as [unknown, Record<string, unknown>];

    // MongoDB rejects an index declaring both, and the index then never exists.
    expect(options['sparse']).toBeUndefined();
  });

  it('no longer declares the single-pool index the migration drops', () => {
    expect(indexes.find(([, options]) => options?.name === 'uniq_single_active_pool')).toBe(
      undefined,
    );
  });

  it('keeps a non-unique lookup index for the common active query', () => {
    // Every read of the ACTIVE pools filters on { status, isArchived }.
    const lookup = indexes.find(([fields]) => {
      const keys = fields as Record<string, unknown>;
      return keys['status'] === 1 && keys['isArchived'] === 1;
    });

    expect(lookup).toBeDefined();
  });
});
