/**
 * Migration 20261123-01: every donation names the merchant and the store whose
 * sale produced it, on a real replica set. Replaces the hand-run script
 * scripts/migrations/backfill-donation-merchant-attribution.ts (removed), which nothing
 * proved had run in production.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/donations-carry
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { MIGRATIONS } from '../migrations';
import { donationsCarryTheirMerchant } from '../migrations/20261123-01-donations-carry-their-merchant';

describe('Migration 20261123-01 donations carry their merchant (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_donation_merchant_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const db = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db;
  };
  const run = async (): Promise<void> => {
    await donationsCarryTheirMerchant.up({ db: db(), connection, log: m => logs.push(m) });
  };
  const order = async (fields: Record<string, unknown>): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await db()
      .collection('orders')
      .insertOne({ _id, ...fields });
    return _id;
  };
  const donation = async (fields: Record<string, unknown>): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await db()
      .collection('userdonations')
      .insertOne({ _id, amount: 0.1, userId: new Types.ObjectId(), ...fields });
    return _id;
  };
  const read = async (id: Types.ObjectId) => {
    const doc = await db().collection('userdonations').findOne({ _id: id });
    return doc;
  };

  const merchantId = new Types.ObjectId();
  const establishmentId = new Types.ObjectId();

  it('is registered, so the release step runs it', () => {
    expect(MIGRATIONS).toContain(donationsCarryTheirMerchant);
  });

  it('copies the merchant and the store from the order onto a donation that has neither', async () => {
    const orderId = await order({ merchantId, establishmentId });
    const id = await donation({ orderId });

    await run();

    const doc = await read(id);
    expect(doc?.['merchantId']).toEqual(merchantId);
    expect(doc?.['establishmentId']).toEqual(establishmentId);
  });

  it('fills only the store on a donation that already names its merchant, keeping that merchant', async () => {
    const keptMerchant = new Types.ObjectId();
    const orderId = await order({ merchantId, establishmentId });
    const id = await donation({ orderId, merchantId: keptMerchant });

    await run();

    const doc = await read(id);
    expect(doc?.['merchantId']).toEqual(keptMerchant);
    expect(doc?.['establishmentId']).toEqual(establishmentId);
  });

  it('also attributes reversed and soft-deleted donations, which the raw collection still holds', async () => {
    const orderId = await order({ merchantId, establishmentId });
    const reversed = await donation({ orderId, reversedAt: new Date() });
    const deleted = await donation({ orderId: await order({ merchantId }), isDeleted: true });

    await run();

    expect((await read(reversed))?.['merchantId']).toEqual(merchantId);
    expect((await read(deleted))?.['merchantId']).toEqual(merchantId);
  });

  it('leaves a donation whose order is missing untouched, gives one whose order has no merchant only its store, and counts both', async () => {
    const missing = await donation({ orderId: new Types.ObjectId() });
    const noMerchant = await donation({ orderId: await order({ establishmentId }) });

    await run();

    expect(await read(missing)).not.toHaveProperty('merchantId');
    expect(await read(noMerchant)).not.toHaveProperty('merchantId');
    expect((await read(noMerchant))?.['establishmentId']).toEqual(establishmentId);
    expect(logs.join('\n')).toContain('2 left without an order merchant');
  });

  it('never overwrites a store already recorded, and a rerun writes nothing', async () => {
    const otherStore = new Types.ObjectId();
    const orderId = await order({ merchantId, establishmentId });
    const kept = await donation({ orderId, merchantId, establishmentId: otherStore });
    const filled = await donation({ orderId: await order({ merchantId, establishmentId }) });

    await run();
    const afterFirst = await read(filled);
    logs.length = 0;
    await run();

    expect((await read(kept))?.['establishmentId']).toEqual(otherStore);
    expect(await read(filled)).toEqual(afterFirst);
    expect(logs.join('\n')).toContain('userdonations: 0 attributed');
  });
});
