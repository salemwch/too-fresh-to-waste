/**
 * Migration 20261104-02 against a real MongoDB replica set.
 *
 * An offer belongs to the company that owns its point: `merchantId` is the
 * establishment's `ownerId`. Before the location-manager fix, an offer a
 * manager created was stored with the manager's own id, so the owner's
 * dashboard, the pricing history and every `merchantId` reader missed it.
 * Orders and payments never copied it (an order takes `establishment.ownerId`,
 * a payment the order's merchant), so offers are the only collection to fix.
 *
 * Each case is a promise the migration makes: what it rewrites, what it leaves
 * alone (the owner's own offers, another role's offers, a point that cannot be
 * found), that a rerun changes nothing, that `updatedAt` stays, and that it
 * works past one batch.
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { MIGRATIONS } from '../migrations';
import { offerMerchantIsOwner } from '../migrations/20261104-02-offer-merchant-is-owner';

const MONGO_URI = requireMongoTestUri();
const LONG_AGO = new Date('2026-09-01T09:00:00.000Z');
/** One more than a batch. */
const PAST_ONE_BATCH = 501;

type Json = Record<string, unknown>;

describe('Migration 20261104-02 offer merchant is owner (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  const owner = new Types.ObjectId();
  const point = new Types.ObjectId();
  const manager = new Types.ObjectId();

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `tftw_offer_owner_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
    await collection('users').insertMany([
      { _id: owner, role: 'merchant' },
      { _id: manager, role: 'location_manager', assignedEstablishmentId: point },
    ]);
    await collection('establishments').insertOne({ _id: point, ownerId: owner });
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const collection = (name: string) => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db.collection(name);
  };

  const run = async (): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await offerMerchantIsOwner.up({ db: connection.db, connection, log: m => logs.push(m) });
  };

  const offer = (over: Json = {}): Json => ({
    _id: new Types.ObjectId(),
    merchantId: manager,
    establishmentId: point,
    status: 'active',
    updatedAt: LONG_AGO,
    ...over,
  });

  const stored = async (doc: Json): Promise<Json> => {
    const found = await collection('offers').findOne({ _id: doc['_id'] as Types.ObjectId });
    return found ?? {};
  };

  it('is registered, so the release step runs it', () => {
    expect(MIGRATIONS).toContain(offerMerchantIsOwner);
  });

  it("moves a manager's offer to the owner of its point, leaving updatedAt as it was", async () => {
    const doc = offer();
    await collection('offers').insertOne(doc as never);

    await run();

    const after = await stored(doc);
    expect(after['merchantId']).toEqual(owner);
    expect(after['updatedAt']).toEqual(LONG_AGO);
    expect(logs.join('\n')).toContain('1 offer(s) moved to their owner');
  });

  it("uses the point's owner, not the manager's current assignment", async () => {
    // The manager now runs another company's point: the offer stays with
    // the company whose point it was posted at.
    const elsewhere = new Types.ObjectId();
    await collection('users').updateOne(
      { _id: manager },
      { $set: { assignedEstablishmentId: elsewhere } },
    );
    const doc = offer();
    await collection('offers').insertOne(doc as never);

    await run();

    expect((await stored(doc))['merchantId']).toEqual(owner);
  });

  it('moves the offer of a closed point too: the owner still owns it', async () => {
    const closed = new Types.ObjectId();
    await collection('establishments').insertOne({ _id: closed, ownerId: owner, isDeleted: true });
    const doc = offer({ establishmentId: closed });
    await collection('offers').insertOne(doc as never);

    await run();

    expect((await stored(doc))['merchantId']).toEqual(owner);
  });

  describe('leaves alone', () => {
    it("the owner's own offer", async () => {
      const doc = offer({ merchantId: owner, updatedAt: LONG_AGO });
      await collection('offers').insertOne(doc as never);

      await run();

      expect(await stored(doc)).toMatchObject({ merchantId: owner, updatedAt: LONG_AGO });
    });

    it('an offer posted by a user who is not a location manager', async () => {
      // A merchant whose offer sits at a point someone else now owns is a
      // decision for a person, not this migration.
      const otherMerchant = new Types.ObjectId();
      await collection('users').insertOne({ _id: otherMerchant, role: 'merchant' });
      const doc = offer({ merchantId: otherMerchant });
      await collection('offers').insertOne(doc as never);

      await run();

      expect((await stored(doc))['merchantId']).toEqual(otherMerchant);
    });

    it.each<[string, Json]>([
      ['a point that no longer exists', { establishmentId: new Types.ObjectId() }],
      ['no point at all', { establishmentId: undefined }],
    ])("a manager's offer at %s, and says so", async (_label, over) => {
      const doc = offer(over);
      await collection('offers').insertOne(doc as never);

      await run();

      expect((await stored(doc))['merchantId']).toEqual(manager);
      expect(logs.join('\n')).toContain('1 offer(s) left: their point has no owner');
    });

    it('a point with no owner on record', async () => {
      const orphan = new Types.ObjectId();
      await collection('establishments').insertOne({ _id: orphan });
      const doc = offer({ establishmentId: orphan });
      await collection('offers').insertOne(doc as never);

      await run();

      expect((await stored(doc))['merchantId']).toEqual(manager);
    });
  });

  it('a rerun changes nothing', async () => {
    const doc = offer();
    await collection('offers').insertOne(doc as never);
    await run();
    const first = await stored(doc);

    logs.length = 0;
    await run();

    expect(await stored(doc)).toEqual(first);
    expect(logs.join('\n')).toContain('0 offer(s) moved to their owner');
  });

  it('works past one batch, managers and offers alike', async () => {
    const managers = Array.from({ length: PAST_ONE_BATCH }, () => new Types.ObjectId());
    await collection('users').insertMany(
      managers.map(_id => ({ _id, role: 'location_manager', assignedEstablishmentId: point })),
    );
    // One offer per manager past the first batch of managers, and a batch and
    // one more of offers under a single manager.
    const docs = [
      ...managers.map(merchantId => offer({ merchantId })),
      ...Array.from({ length: PAST_ONE_BATCH }, () => offer()),
    ];
    await collection('offers').insertMany(docs as never[]);

    await run();

    expect(await collection('offers').countDocuments({ merchantId: { $ne: owner } })).toBe(0);
    expect(logs.join('\n')).toContain(`${docs.length} offer(s) moved to their owner`);
  });
});
