/**
 * Release step `order-line-impact`: every order line stored under an impact
 * method older than the current one (1: unsourced "ADEME" factors; 2: five
 * unsourced category carbon factors) is restated to the current method (3:
 * one FAO 2013 factor for every food, owner 2026-11-24), on a real replica set.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/order-line-impact
 */
import { IMPACT_METHODOLOGY } from '@foodwaste/shared';
import mongoose, { Connection, Types } from 'mongoose';

import { beforeEachBulkWrite } from '../../../test/helpers/before-bulk-write';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { IMPACT_METHOD_VERSION } from '../../analytics/constants/sustainability.constants';
import { RELEASE_STEPS } from '../release-steps';
import { orderLineImpact } from '../release-steps/order-line-impact';

/** A stored line; by default an unknown-category surprise bag as method 1 wrote it. */
const line = (fields: Record<string, unknown> = {}) => ({
  methodVersion: 1,
  kgPerUnit: 0.4,
  weightSource: 'category_estimate',
  offerType: 'surprise_bag',
  category: '',
  multiplier: 2.5,
  carbonPerKg: 3.5,
  waterPerKg: 1500,
  basis: 'order_time',
  ...fields,
});

/** What each older method stored for a category (carbon, water per kg). */
const STORED: Record<number, Record<string, [number, number]>> = {
  1: { Meat: [27, 15415], Seafood: [13.6, 3691], Salad: [2, 322], Bakery: [3.5, 1608] },
  2: { Meat: [27, 190], Seafood: [13.6, 190], Salad: [2, 190], Bakery: [2.5, 190] },
};

const CASES = [1, 2].flatMap(version =>
  Object.entries(STORED[version] ?? {}).map(
    ([category, [carbon, water]]) => [version, category, carbon, water] as const,
  ),
);

describe('Release step order-line-impact (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_line_impact_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const orders = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db.collection('orders');
  };
  const run = async (dryRun = false, db = connection.db): Promise<void> => {
    if (!db) {
      throw new Error('no db');
    }
    await orderLineImpact.run({
      db,
      connection,
      log: (m: string) => logs.push(m),
      dryRun,
    });
  };
  const order = async (items: Record<string, unknown>[]): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await orders().insertOne({ _id, items, updatedAt: new Date('2026-11-01T10:00:00Z') });
    return _id;
  };
  const linesOf = async (id: Types.ObjectId) =>
    ((await orders().findOne({ _id: id }))?.['items'] ?? []) as {
      impact?: Record<string, unknown> | null;
    }[];

  it('runs on every deploy, as the one impact restatement step', () => {
    expect(RELEASE_STEPS).toContain(orderLineImpact);
    expect(RELEASE_STEPS.map(step => step.name)).not.toContain('order-line-impact-v2');
  });

  it('restates to the version the app writes now', () => {
    expect(IMPACT_METHOD_VERSION).toBe(3);
  });

  it.each(CASES)(
    'restates a method %i %s line to the one factor for every food, keeping its weight',
    async (version, category, carbon, water) => {
      const stored = line({
        methodVersion: version,
        category,
        carbonPerKg: carbon,
        waterPerKg: water,
        kgPerUnit: 0.5,
        multiplier: 2.5,
      });
      const id = await order([{ quantity: 2, impact: stored }]);

      await run();

      const [restated] = await linesOf(id);
      expect(restated?.impact).toEqual({
        ...stored,
        methodVersion: 3,
        carbonPerKg: IMPACT_METHODOLOGY.co2KgPerKg,
        waterPerKg: IMPACT_METHODOLOGY.waterLitresPerKg,
      });
      expect(logs).toContain('orders: 1 order line(s) restated to impact method 3');
    },
  );

  it('restates every older line of an order and leaves the others alone', async () => {
    // A current line keeps what it stores, even a figure the step would not write.
    const current = line({ methodVersion: 3, carbonPerKg: 4, waterPerKg: 190, kgPerUnit: 3 });
    // A version newer than this code (a rolled-back deploy) is not this code's to restate.
    const newer = line({ methodVersion: 4, carbonPerKg: 7, waterPerKg: 100 });
    const malformed = line({ methodVersion: '2', carbonPerKg: 27 });
    const id = await order([
      { impact: line() },
      { impact: current },
      { impact: null },
      { offerTitle: 'no impact field' },
      { impact: line({ methodVersion: 2, category: 'Meat', carbonPerKg: 27, waterPerKg: 190 }) },
      { impact: newer },
      { impact: malformed },
    ]);

    await run();

    const lines = await linesOf(id);
    expect(lines[0]?.impact?.['carbonPerKg']).toBe(2.5);
    expect(lines[0]?.impact?.['methodVersion']).toBe(3);
    expect(lines[1]?.impact).toEqual(current);
    expect(lines[2]?.impact).toBeNull();
    expect(lines[3]).not.toHaveProperty('impact');
    expect(lines[4]?.impact?.['carbonPerKg']).toBe(2.5);
    expect(lines[4]?.impact?.['methodVersion']).toBe(3);
    expect(lines[5]?.impact).toEqual(newer);
    expect(lines[6]?.impact).toEqual(malformed);
    expect(logs).toContain('orders: 2 order line(s) restated to impact method 3');
  });

  it('writes a line only while it holds the version it read', async () => {
    const id = await order([{ impact: line() }, { impact: line({ methodVersion: 2 }) }]);
    // Between the batch read and its write, the first line moves on (another
    // writer): the step must not overwrite what it did not read.
    const moved = line({ methodVersion: 2, carbonPerKg: 27, waterPerKg: 190 });
    const db = connection.db
      ? beforeEachBulkWrite(connection.db, async () => {
          await orders().updateOne({ _id: id }, { $set: { 'items.0.impact': moved } });
        })
      : undefined;

    await run(false, db);

    const lines = await linesOf(id);
    expect(lines[0]?.impact).toEqual(moved);
    expect(lines[1]?.impact?.['methodVersion']).toBe(3);
    expect(logs).toContain('orders: 1 order line(s) restated to impact method 3');
  });

  it('leaves an order with only current lines untouched', async () => {
    const current = line({ methodVersion: 3, carbonPerKg: 2.5, waterPerKg: 190 });
    const id = await order([{ impact: current }]);
    const before = await orders().findOne({ _id: id });

    await run();

    expect(await orders().findOne({ _id: id })).toEqual(before);
    expect(logs).toContain('orders: 0 order line(s) restated to impact method 3');
  });

  it('runs again without changing anything, and leaves updatedAt as it was', async () => {
    const id = await order([{ impact: line() }, { impact: line({ methodVersion: 2 }) }]);
    await run();
    const once = await orders().findOne({ _id: id });

    logs.length = 0;
    await run();

    expect(await orders().findOne({ _id: id })).toEqual(once);
    expect(once?.['updatedAt']).toEqual(new Date('2026-11-01T10:00:00Z'));
    expect(logs).toContain('orders: 0 order line(s) restated to impact method 3');
  });

  it('crosses batches', async () => {
    await Promise.all(
      Array.from({ length: 503 }, async (_, i) => {
        const id = await order([{ impact: line({ methodVersion: (i % 2) + 1 }) }]);
        return id;
      }),
    );

    await run();

    expect(await orders().countDocuments({ 'items.impact.methodVersion': { $lt: 3 } })).toBe(0);
    expect(logs).toContain('orders: 503 order line(s) restated to impact method 3');
  });

  it('only counts in a dry run', async () => {
    const id = await order([{ impact: line() }, { impact: line({ methodVersion: 2 }) }]);
    await order([{ impact: line({ methodVersion: 3, carbonPerKg: 2.5, waterPerKg: 190 }) }]);

    await run(true);

    const lines = await linesOf(id);
    expect(lines.map(l => l.impact?.['methodVersion'])).toEqual([1, 2]);
    expect(logs).toEqual([
      'orders: 1 order(s) with lines below impact method 3 would be restated',
      'orders: 0 order line(s) with an impact but no numeric method version, left as they are',
    ]);
  });

  /**
   * A line whose impact names no method (missing, null, a string) cannot be
   * placed below or above the current one, so the step cannot restate it.
   * It is counted and logged on every run, dry or not, and never written.
   */
  describe('lines it cannot restate', () => {
    const unplaceable = [
      line({ methodVersion: undefined }),
      line({ methodVersion: null }),
      line({ methodVersion: '2' }),
      line({ methodVersion: { v: 1 } }),
    ];
    const UNPLACEABLE_LOG = (n: number): string =>
      `orders: ${n} order line(s) with an impact but no numeric method version, left as they are`;

    it.each([false, true])('counts them and leaves them as stored (dry run: %s)', async dryRun => {
      const first = await order([
        { impact: unplaceable[0] },
        { impact: line() },
        { impact: unplaceable[1] },
      ]);
      const second = await order([{ impact: unplaceable[2] }, { impact: unplaceable[3] }]);
      // Not this step's concern: no impact at all (the backfill's), and a current line.
      await order([
        { impact: null },
        { offerTitle: 'no impact field' },
        { impact: line({ methodVersion: 3 }) },
      ]);
      const before = [await linesOf(first), await linesOf(second)];

      await run(dryRun);

      expect(logs).toContain(UNPLACEABLE_LOG(4));
      const after = [await linesOf(first), await linesOf(second)];
      expect(after[0]?.[0]).toEqual(before[0]?.[0]);
      expect(after[0]?.[2]).toEqual(before[0]?.[2]);
      expect(after[1]).toEqual(before[1]);
    });

    it('counts an impact stored as a string, a number or an array (even of a current line), and leaves it as stored', async () => {
      const id = await order([
        { impact: 'co2: 2.5' },
        { impact: 42 },
        { impact: [] },
        { impact: line({ methodVersion: 3 }) },
      ]);
      // Alone on its order: only an array test in the query finds it.
      const arrayOnly = await order([{ impact: [line({ methodVersion: 3 })] }]);
      const before = [await linesOf(id), await linesOf(arrayOnly)];

      await run();

      expect(logs).toContain(UNPLACEABLE_LOG(4));
      expect([await linesOf(id), await linesOf(arrayOnly)]).toEqual(before);
    });

    it('logs zero when every impact names its method', async () => {
      await order([{ impact: line() }, { impact: line({ methodVersion: 3 }) }]);

      await run();

      expect(logs).toContain(UNPLACEABLE_LOG(0));
    });

    it('counts across batches', async () => {
      await Promise.all(
        Array.from({ length: 502 }, async () => {
          const id = await order([{ impact: line({ methodVersion: null }) }]);
          return id;
        }),
      );

      await run();

      expect(logs).toContain(UNPLACEABLE_LOG(502));
    });
  });
});
