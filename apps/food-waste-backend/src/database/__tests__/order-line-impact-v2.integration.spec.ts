/**
 * Release step `order-line-impact-v2`: order lines stored under the first
 * impact method (unsourced "ADEME" factors) are restated to the sourced one
 * (`IMPACT_METHODOLOGY`), on a real replica set.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/order-line-impact-v2
 */
import { IMPACT_METHODOLOGY } from '@foodwaste/shared';
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { IMPACT_METHOD_VERSION } from '../../analytics/constants/sustainability.constants';
import { RELEASE_STEPS } from '../release-steps';
import { orderLineImpactV2 } from '../release-steps/order-line-impact-v2';

/** A line as version 1 stored it: 3.5 kg CO2e and 1,500 L per kg for unknown food. */
const v1 = (fields: Record<string, unknown> = {}) => ({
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

describe('Release step order-line-impact-v2 (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_line_impact_v2_${process.pid}_${Date.now()}`,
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
  const run = async (dryRun = false): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await orderLineImpactV2.run({
      db: connection.db,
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

  it('runs on every deploy', () => {
    expect(RELEASE_STEPS).toContain(orderLineImpactV2);
  });

  it('is the version the app writes now', () => {
    expect(IMPACT_METHOD_VERSION).toBe(2);
  });

  it('restates a line of unknown food to the methodology factors, keeping its weight', async () => {
    const id = await order([{ quantity: 2, impact: v1() }]);

    await run();

    const [line] = await linesOf(id);
    expect(line?.impact).toEqual(
      v1({
        methodVersion: 2,
        carbonPerKg: IMPACT_METHODOLOGY.co2KgPerKg,
        waterPerKg: IMPACT_METHODOLOGY.waterLitresPerKg,
      }),
    );
    expect(logs).toContain('orders: 1 order line(s) restated to impact method 2');
  });

  it.each([
    ['meat', 'Meat', 27],
    ['fish', 'Seafood', 13.6],
    ['dairy', 'cheese', 9.8],
    ['vegetables', 'Salad', 2],
    ['fruits', 'Fruit', 1.1],
  ])('keeps the %s carbon factor and takes the one water factor', async (_g, category, carbon) => {
    const id = await order([{ impact: v1({ category, carbonPerKg: carbon, waterPerKg: 15415 }) }]);

    await run();

    const [line] = await linesOf(id);
    expect(line?.impact?.['carbonPerKg']).toBe(carbon);
    expect(line?.impact?.['waterPerKg']).toBe(190);
    expect(line?.impact?.['methodVersion']).toBe(2);
  });

  it('restates every version 1 line of an order and leaves the others alone', async () => {
    const current = v1({ methodVersion: 2, carbonPerKg: 2.5, waterPerKg: 190, kgPerUnit: 3 });
    const id = await order([
      { impact: v1() },
      { impact: current },
      { impact: null },
      { offerTitle: 'no impact field' },
      { impact: v1({ category: 'bread' }) },
    ]);

    await run();

    const lines = await linesOf(id);
    expect(lines[0]?.impact?.['carbonPerKg']).toBe(2.5);
    expect(lines[1]?.impact).toEqual(current);
    expect(lines[2]?.impact).toBeNull();
    expect(lines[3]).not.toHaveProperty('impact');
    // Bread has a weight of its own but no carbon group: the methodology factor.
    expect(lines[4]?.impact?.['carbonPerKg']).toBe(2.5);
    expect(lines[4]?.impact?.['methodVersion']).toBe(2);
  });

  it('reads a malformed stored category as no category', async () => {
    const id = await order([{ impact: v1({ category: 42 }) }]);

    await run();

    const [line] = await linesOf(id);
    expect(line?.impact?.['carbonPerKg']).toBe(2.5);
    expect(line?.impact?.['category']).toBe(42);
  });

  it('runs again without changing anything, and leaves updatedAt as it was', async () => {
    const id = await order([{ impact: v1() }]);
    await run();
    const once = await orders().findOne({ _id: id });

    logs.length = 0;
    await run();

    expect(await orders().findOne({ _id: id })).toEqual(once);
    expect(once?.['updatedAt']).toEqual(new Date('2026-11-01T10:00:00Z'));
    expect(logs).toContain('orders: 0 order line(s) restated to impact method 2');
  });

  it('crosses batches', async () => {
    const ids = await Promise.all(
      Array.from({ length: 503 }, async () => {
        const id = await order([{ impact: v1() }]);
        return id;
      }),
    );

    await run();

    expect(await orders().countDocuments({ 'items.impact.methodVersion': 1 })).toBe(0);
    expect(ids).toHaveLength(503);
    expect(logs).toContain('orders: 503 order line(s) restated to impact method 2');
  });

  it('only counts in a dry run', async () => {
    const id = await order([{ impact: v1() }, { impact: v1() }]);

    await run(true);

    const lines = await linesOf(id);
    expect(lines.map(line => line.impact?.['methodVersion'])).toEqual([1, 1]);
    expect(logs).toEqual(['orders: 1 order(s) with impact method 1 lines would be restated']);
  });
});
