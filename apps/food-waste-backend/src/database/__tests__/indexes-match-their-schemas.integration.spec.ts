/**
 * Migration 20261106-01 against a real MongoDB replica set.
 *
 * scripts/mongo-init.js used to create its own indexes on every database
 * docker compose built, and three contradict the schemas: `users.email_1`
 * unique over every account, `users.phoneNumber_1` unique sparse and
 * `reviews.orderId_1` unique. The migration rebuilds all three as declared,
 * and only when they differ. It also brings in one account per verified phone
 * number (owner, 2026-11-07): the oldest of a number's verified live accounts
 * keeps the flag, the others keep their number unverified, and
 * `one_verified_phone` is built before `phoneNumber_1` loses its uniqueness.
 * Each case is a promise it makes: the stale shape converges, a database already
 * right is not touched, each rule holds after every index operation, an
 * interrupted run finishes, a rerun changes nothing, the log names no number,
 * indexes no schema declares are left alone.
 *
 * Run locally: LOCAL_DB_ENV_FILE=<root .env> pnpm --filter @foodwaste/backend
 *   test:db:local src/database/__tests__/indexes-match-their-schemas
 */
import mongoose, { Connection, Types, type mongo } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { ONE_LIVE_REVIEW_PER_ORDER_INDEX, Review } from '../../reviews/schemas/review.schema';
import { ONE_VERIFIED_PHONE_INDEX, User } from '../../users/schemas/user.schema';
import {
  EMAIL_BRIDGE_INDEX,
  indexesMatchTheirSchemas,
} from '../migrations/20261106-01-indexes-match-their-schemas';
import { registerAllModels } from '../schema-registry';

const MONGO_URI = requireMongoTestUri();
const DUPLICATE_KEY = 11000;
const PHONE = '+21620123456';
const OTHER_PHONE = '+21622345678';

type Json = Record<string, unknown>;

/** What decides an index's behaviour, by name. */
type Shape = Record<string, { key: Json; unique?: true; sparse?: true; partial?: Json }>;

describe('Migration 20261106-01 indexes match their schemas (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `tftw_index_converge_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
    // What the release step does before running migrations (database/migrate.ts).
    registerAllModels(connection);
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const db = (): mongo.Db => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db;
  };
  const users = () => db().collection('users');
  const reviews = () => db().collection('reviews');

  const run = async (on: mongo.Db = db()): Promise<void> => {
    await indexesMatchTheirSchemas.up({ db: on, connection, log: m => logs.push(m) });
  };

  /** The indexes scripts/mongo-init.js created, as it created them. */
  const buildMongoInitIndexes = async (): Promise<void> => {
    await users().createIndex({ email: 1 }, { unique: true });
    await users().createIndex({ phoneNumber: 1 }, { unique: true, sparse: true });
    await reviews().createIndex({ establishmentId: 1 });
    await reviews().createIndex({ userId: 1 });
    await reviews().createIndex({ orderId: 1 }, { unique: true });
  };

  /** Every index the schemas declare, as the release step builds them. */
  const buildSchemaIndexes = async (): Promise<void> => {
    await connection.model(User.name).createIndexes();
    await connection.model(Review.name).createIndexes();
  };

  const shape = async (collection: mongo.Collection): Promise<Shape> => {
    const out: Shape = {};
    for (const index of await collection.indexes()) {
      out[String(index.name)] = {
        key: index.key as Json,
        ...(index.unique === true ? { unique: true as const } : {}),
        ...(index.sparse === true ? { sparse: true as const } : {}),
        ...(index.partialFilterExpression
          ? { partial: index.partialFilterExpression as Json }
          : {}),
      };
    }
    return out;
  };

  /**
   * The database handle the migration gets, with every createIndex and
   * dropIndex followed by `afterStep`: the only way to observe the state
   * between its index operations.
   */
  const observed = (
    afterStep: (collection: string, step: string) => Promise<void> | void,
  ): mongo.Db =>
    new Proxy(db(), {
      get(target, prop) {
        if (prop !== 'collection') {
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return (name: string) => {
          const collection = target.collection(name);
          return new Proxy(collection, {
            get(inner, method) {
              const value: unknown = Reflect.get(inner, method, inner);
              if (typeof value !== 'function') {
                return value;
              }
              if (method !== 'createIndex' && method !== 'dropIndex') {
                return value.bind(inner);
              }
              return async (...args: unknown[]) => {
                const result: unknown = await value.apply(inner, args);
                const label =
                  method === 'dropIndex'
                    ? `drop ${String(args[0])}`
                    : `create ${String((args[1] as Json | undefined)?.['name'])}`;
                await afterStep(name, label);
                return result;
              };
            },
          });
        };
      },
    });

  /** Whether inserting `doc` is refused as a duplicate key. */
  const refused = async (collection: mongo.Collection, doc: Json): Promise<boolean> => {
    try {
      const { insertedId } = await collection.insertOne({ ...doc, _id: new Types.ObjectId() });
      await collection.deleteOne({ _id: insertedId });
      return false;
    } catch (err) {
      if ((err as { code?: unknown }).code === DUPLICATE_KEY) {
        return true;
      }
      throw err;
    }
  };

  describe('a database built by docker compose (the stale shape)', () => {
    beforeEach(buildMongoInitIndexes);

    it('rebuilds users.email_1 and reviews.orderId_1 as the schemas declare', async () => {
      await run();

      const u = await shape(users());
      const r = await shape(reviews());
      expect(u['email_1']).toEqual({
        key: { email: 1 },
        unique: true,
        partial: { deletedAt: null },
      });
      expect(r['orderId_1']).toEqual({ key: { orderId: 1 }, sparse: true });
      expect(r[ONE_LIVE_REVIEW_PER_ORDER_INDEX.options.name]).toEqual({
        key: { orderId: 1 },
        unique: true,
        partial: ONE_LIVE_REVIEW_PER_ORDER_INDEX.options.partialFilterExpression,
      });
      expect(u[EMAIL_BRIDGE_INDEX.name]).toBeUndefined();
      expect(u['phoneNumber_1']).toEqual({ key: { phoneNumber: 1 }, sparse: true });
      expect(u[ONE_VERIFIED_PHONE_INDEX.options.name]).toEqual({
        key: { phoneNumber: 1 },
        unique: true,
        partial: ONE_VERIFIED_PHONE_INDEX.options.partialFilterExpression,
      });
      expect(logs).toEqual([
        'users.email_1 rebuilt as declared',
        '0 account(s) unverified across 0 number(s) held by more than one verified account',
        'users.one_verified_phone built',
        'users.phoneNumber_1 rebuilt as declared',
        'reviews.orderId_1 rebuilt as declared',
      ]);
    });

    it('leaves indexes no schema declares in place', async () => {
      await run();

      expect(Object.keys(await shape(reviews()))).toEqual(
        expect.arrayContaining(['userId_1', 'establishmentId_1']),
      );
    });

    it('a closed account no longer holds its email; a live one still does', async () => {
      await users().insertOne({ email: 'closed@example.com', deletedAt: new Date() });
      await users().insertOne({ email: 'live@example.com', deletedAt: null });
      // Before: the stale index counts the closed account too.
      expect(await refused(users(), { email: 'closed@example.com', deletedAt: null })).toBe(true);

      await run();

      expect(await refused(users(), { email: 'closed@example.com', deletedAt: null })).toBe(false);
      expect(await refused(users(), { email: 'live@example.com' })).toBe(true);
    });

    it('email uniqueness among live accounts holds after every index operation', async () => {
      await users().insertOne({ email: 'taken@example.com', deletedAt: null });
      const steps: string[] = [];

      await run(
        observed(async (collection, step) => {
          if (collection === 'users') {
            const ok = await refused(users(), { email: 'taken@example.com' });
            steps.push(`${step}: ${ok ? 'duplicate refused' : 'DUPLICATE ACCEPTED'}`);
          }
        }),
      );

      expect(steps).toEqual([
        `create ${EMAIL_BRIDGE_INDEX.name}: duplicate refused`,
        'drop email_1: duplicate refused',
        'create email_1: duplicate refused',
        `drop ${EMAIL_BRIDGE_INDEX.name}: duplicate refused`,
        `create ${ONE_VERIFIED_PHONE_INDEX.options.name}: duplicate refused`,
        'drop phoneNumber_1: duplicate refused',
        'create phoneNumber_1: duplicate refused',
      ]);
    });

    it('a second verified account on a number is refused after every index operation', async () => {
      const verified = { phoneNumber: PHONE, isPhoneVerified: true };
      await users().insertOne({ email: 'holder@example.com', ...verified });
      let seq = 0;
      const steps: string[] = [];

      await run(
        observed(async (collection, step) => {
          if (collection === 'users' && step.includes('hone')) {
            seq += 1;
            const ok = await refused(users(), { email: `second${seq}@example.com`, ...verified });
            steps.push(`${step}: ${ok ? 'duplicate refused' : 'DUPLICATE ACCEPTED'}`);
          }
        }),
      );

      expect(steps).toEqual([
        `create ${ONE_VERIFIED_PHONE_INDEX.options.name}: duplicate refused`,
        'drop phoneNumber_1: duplicate refused',
        'create phoneNumber_1: duplicate refused',
      ]);
    });

    it('then a number may repeat unverified, and a closed holder frees it', async () => {
      await users().insertOne({
        email: 'holder@example.com',
        phoneNumber: PHONE,
        isPhoneVerified: true,
        deletedAt: new Date(),
      });
      await run();

      await users().insertOne({ email: 'typed@example.com', phoneNumber: PHONE });
      await users().insertOne({
        email: 'new@example.com',
        phoneNumber: PHONE,
        isPhoneVerified: true,
      });

      expect(await users().countDocuments({ phoneNumber: PHONE })).toBe(3);
    });

    it('finishes a run that stopped after building one_verified_phone', async () => {
      await users().createIndex(ONE_VERIFIED_PHONE_INDEX.fields, ONE_VERIFIED_PHONE_INDEX.options);

      await run();

      expect((await shape(users()))['phoneNumber_1']).toEqual({
        key: { phoneNumber: 1 },
        sparse: true,
      });
    });

    it('one live review per order holds after every index operation', async () => {
      const orderId = new Types.ObjectId();
      await reviews().insertOne({ orderId, isDeleted: false });
      const steps: string[] = [];

      await run(
        observed(async (collection, step) => {
          if (collection === 'reviews') {
            const ok = await refused(reviews(), { orderId, isDeleted: false });
            steps.push(`${step}: ${ok ? 'duplicate refused' : 'DUPLICATE ACCEPTED'}`);
          }
        }),
      );

      expect(steps).toEqual([
        `create ${ONE_LIVE_REVIEW_PER_ORDER_INDEX.options.name}: duplicate refused`,
        'drop orderId_1: duplicate refused',
        'create orderId_1: duplicate refused',
      ]);
      // A deleted review no longer holds its order.
      expect(await refused(reviews(), { orderId, isDeleted: true })).toBe(false);
    });

    it('a rerun changes nothing', async () => {
      await run();
      const once = { users: await shape(users()), reviews: await shape(reviews()) };

      await run();

      expect({ users: await shape(users()), reviews: await shape(reviews()) }).toEqual(once);
    });
  });

  describe('a database already as the schemas declare', () => {
    beforeEach(buildSchemaIndexes);

    it('is not touched: no index created or dropped', async () => {
      const before = { users: await shape(users()), reviews: await shape(reviews()) };
      const steps: string[] = [];

      await run(
        observed((collection, step) => {
          steps.push(`${collection} ${step}`);
        }),
      );

      expect(steps).toEqual([]);
      expect({ users: await shape(users()), reviews: await shape(reviews()) }).toEqual(before);
      expect(logs).toEqual([
        'users.email_1 already as declared',
        'users.one_verified_phone already built',
        'users.phoneNumber_1 already as declared',
        'reviews.orderId_1 already as declared',
      ]);
    });

    it('finishes a run that stopped after dropping email_1', async () => {
      await users().dropIndex('email_1');
      await users().createIndex(EMAIL_BRIDGE_INDEX.keys, {
        ...EMAIL_BRIDGE_INDEX.options,
        name: EMAIL_BRIDGE_INDEX.name,
      });

      await run();

      const u = await shape(users());
      expect(u['email_1']).toEqual({
        key: { email: 1 },
        unique: true,
        partial: { deletedAt: null },
      });
      expect(u[EMAIL_BRIDGE_INDEX.name]).toBeUndefined();
    });

    it('finishes a run that stopped after rebuilding email_1', async () => {
      await users().createIndex(EMAIL_BRIDGE_INDEX.keys, {
        ...EMAIL_BRIDGE_INDEX.options,
        name: EMAIL_BRIDGE_INDEX.name,
      });

      await run();

      expect((await shape(users()))[EMAIL_BRIDGE_INDEX.name]).toBeUndefined();
    });
  });

  describe('verified live duplicates of a number', () => {
    const OLDEST = new Date('2026-01-01T00:00:00.000Z');
    const LATER = new Date('2026-06-01T00:00:00.000Z');

    /** A database as the release step left it before this rule: everything but the new index. */
    const beforeTheRule = async (): Promise<void> => {
      await buildSchemaIndexes();
      await users().dropIndex(ONE_VERIFIED_PHONE_INDEX.options.name);
    };
    const account = async (over: Json): Promise<Types.ObjectId> => {
      const _id = new Types.ObjectId();
      await users().insertOne({
        _id,
        email: `${_id.toHexString()}@example.com`,
        phoneNumber: PHONE,
        isPhoneVerified: true,
        deletedAt: null,
        createdAt: LATER,
        updatedAt: LATER,
        ...over,
      });
      return _id;
    };
    const read = async (_id: Types.ObjectId): Promise<Json> => {
      const doc = await users().findOne({ _id });
      if (!doc) {
        throw new Error('account gone');
      }
      return doc as Json;
    };

    beforeEach(beforeTheRule);

    it('the oldest keeps the flag; the others keep their number, unverified', async () => {
      const later = await account({});
      const oldest = await account({ createdAt: OLDEST });

      await run();

      expect(await read(oldest)).toMatchObject({ phoneNumber: PHONE, isPhoneVerified: true });
      expect(await read(later)).toMatchObject({ phoneNumber: PHONE, isPhoneVerified: false });
      // Not an edit of the account.
      expect((await read(later))['updatedAt']).toEqual(LATER);
    });

    it('written the same instant: the lower id keeps it', async () => {
      const [a, b] = [new Types.ObjectId(), new Types.ObjectId()].sort((x, y) =>
        String(x).localeCompare(String(y)),
      );
      await account({ _id: b });
      await account({ _id: a });

      await run();

      expect((await read(a as Types.ObjectId))['isPhoneVerified']).toBe(true);
      expect((await read(b as Types.ObjectId))['isPhoneVerified']).toBe(false);
    });

    it('a row with no deletedAt counts as live', async () => {
      const oldest = await account({ createdAt: OLDEST });
      const noField = await account({ deletedAt: undefined });
      await users().updateOne({ _id: noField }, { $unset: { deletedAt: '' } });

      await run();

      expect((await read(oldest))['isPhoneVerified']).toBe(true);
      expect((await read(noField))['isPhoneVerified']).toBe(false);
    });

    it('a closed, an unverified and a lone verified account are left alone', async () => {
      const closed = await account({ deletedAt: new Date(), createdAt: OLDEST });
      const lone = await account({});
      const typed = await account({ isPhoneVerified: false });
      const elsewhere = await account({ phoneNumber: OTHER_PHONE });

      await run();

      expect((await read(closed))['isPhoneVerified']).toBe(true);
      expect((await read(lone))['isPhoneVerified']).toBe(true);
      expect((await read(typed))['isPhoneVerified']).toBe(false);
      expect((await read(elsewhere))['isPhoneVerified']).toBe(true);
    });

    it('a verified flag with no number is not a claim on one: the index still builds', async () => {
      await account({ phoneNumber: undefined });
      await users().updateMany({}, { $unset: { phoneNumber: '' } });
      await account({ phoneNumber: null });

      await run();

      expect((await shape(users()))[ONE_VERIFIED_PHONE_INDEX.options.name]).toBeDefined();
    });

    it('logs counts, never a number', async () => {
      await account({});
      await account({});
      await account({});

      await run();

      expect(logs).toContain(
        '2 account(s) unverified across 1 number(s) held by more than one verified account',
      );
      expect(logs.join('\n')).not.toContain(PHONE);
    });

    it('then builds the index, which refuses a new duplicate', async () => {
      await account({});
      await account({});

      await run();

      expect(
        await refused(users(), {
          email: 'late@example.com',
          phoneNumber: PHONE,
          isPhoneVerified: true,
        }),
      ).toBe(true);
    });

    it('works past one batch of numbers', async () => {
      const numbers = Array.from({ length: 1_205 }, (_, i) => `+2162${String(i).padStart(7, '0')}`);
      await users().insertMany(
        numbers.flatMap(phoneNumber =>
          [OLDEST, LATER].map((createdAt, i) => ({
            email: `${i}${phoneNumber}@example.com`,
            phoneNumber,
            isPhoneVerified: true,
            deletedAt: null,
            createdAt,
          })),
        ),
      );

      await run();

      expect(await users().countDocuments({ isPhoneVerified: true })).toBe(numbers.length);
      expect(await users().countDocuments({ isPhoneVerified: false })).toBe(numbers.length);
    });

    it('a rerun changes nothing', async () => {
      await account({});
      await account({});
      await run();
      const once = await users().find({}).sort({ _id: 1 }).toArray();

      await run();

      expect(await users().find({}).sort({ _id: 1 }).toArray()).toEqual(once);
    });

    it('without the migration, the index refuses to build over them', async () => {
      await account({});
      await account({});

      await expect(
        users().createIndex(ONE_VERIFIED_PHONE_INDEX.fields, ONE_VERIFIED_PHONE_INDEX.options),
      ).rejects.toMatchObject({ code: DUPLICATE_KEY });
    });
  });

  it('a database with neither collection: nothing to do, nothing created', async () => {
    await run();

    const names = (await db().listCollections().toArray()).map(c => c.name);
    expect(names).toEqual([]);
  });

  it('why the bridge is not { email: 1 }: MongoDB refuses the same key and filter under another name', async () => {
    await users().createIndex(
      { email: 1 },
      { unique: true, partialFilterExpression: { deletedAt: null } },
    );

    await expect(
      users().createIndex(
        { email: 1 },
        { unique: true, partialFilterExpression: { deletedAt: null }, name: 'email_again' },
      ),
    ).rejects.toMatchObject({ codeName: 'IndexOptionsConflict' });
  });
});
