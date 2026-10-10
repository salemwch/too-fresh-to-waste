/**
 * The migration CLI against the local container: that a dry run sends only
 * read commands to the server, and that local execution still works end to
 * end. Remote refusal is covered without a network in the .cli.spec.ts suite.
 *
 * Same isolation as the scenario suite: MONGO_TEST_URI only, local hosts only,
 * and a dedicated database that is dropped before and after.
 */
import { MongoClient, ObjectId, type CommandStartedEvent } from 'mongodb';

import {
  main,
  repairWronglyExpiredOrders,
} from '../../scripts/migrations/fix-wrongly-expired-orders';
import { requireMongoTestUri } from '../helpers/mongo-test-uri';

const TEST_DB = 'toofreshtowaste_repair_cli_test';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/** Commands a read-only run may send. Anything else is a write or a transaction. */
const READ_ONLY_COMMANDS = new Set([
  'find',
  'getMore',
  'killCursors',
  'endSessions',
  'ping',
  'hello',
  'isMaster',
  'saslStart',
  'saslContinue',
  'buildInfo',
]);

/** MONGO_TEST_URI, re-pointed at TEST_DB. Credentials stay where the helper put them. */
function localTestUri(): string {
  const uri = new URL(requireMongoTestUri());
  if (uri.protocol !== 'mongodb:' || !LOCAL_HOSTS.has(uri.hostname)) {
    throw new Error('Refusing to run: MONGO_TEST_URI must point at the local Mongo container.');
  }
  uri.searchParams.set('authSource', uri.pathname.slice(1) || 'admin');
  uri.pathname = `/${TEST_DB}`;
  return uri.toString();
}

describe('fix-wrongly-expired-orders CLI (real replica set)', () => {
  let client: MongoClient;
  let uri: string;
  const silent = { log: jest.fn(), error: jest.fn() };
  const orders = () => client.db(TEST_DB).collection('orders');
  const offers = () => client.db(TEST_DB).collection('offers');

  const seedEligible = async (): Promise<{ orderId: ObjectId; offerId: ObjectId }> => {
    const { insertedId: offerId } = await offers().insertOne({ reservedQuantity: 0 });
    const { insertedId: orderId } = await orders().insertOne({
      orderNumber: 'ORD-1776675600000-901',
      status: 'expired',
      paymentStatus: 'paid',
      deliveryMode: 'pickup',
      expiredAt: new Date('2026-04-20T18:31:00Z'),
      cancellationReason: 'Order expired automatically',
      pickupDetails: { actualPickupTime: new Date('2026-04-20T17:10:00Z') },
      items: [{ offerId, quantity: 2 }],
    });
    return { orderId, offerId };
  };

  const snapshot = async () => ({
    orders: await orders().find().toArray(),
    offers: await offers().find().toArray(),
  });

  beforeAll(async () => {
    uri = localTestUri();
    client = new MongoClient(uri);
    await client.connect();
    await client.db(TEST_DB).dropDatabase();
  });

  afterEach(async () => {
    await client.db(TEST_DB).dropDatabase();
  });

  afterAll(async () => {
    await client.db(TEST_DB).dropDatabase();
    await client.close();
  });

  it('dry run sends only read commands to the server', async () => {
    await seedEligible();
    const monitored = new MongoClient(uri, { monitorCommands: true });
    const sent: string[] = [];
    monitored.on('commandStarted', (e: CommandStartedEvent) => sent.push(e.commandName));
    await monitored.connect();

    try {
      const summary = await repairWronglyExpiredOrders(monitored, false, {
        dbName: TEST_DB,
        log: () => undefined,
      });
      expect(summary.found).toBe(1);
    } finally {
      await monitored.close();
    }

    expect(sent).toContain('find');
    expect(sent.filter(name => !READ_ONLY_COMMANDS.has(name))).toEqual([]);
  });

  it('a monitored execute is seen writing, so the read-only assertion can fail', async () => {
    await seedEligible();
    const monitored = new MongoClient(uri, { monitorCommands: true });
    const sent: string[] = [];
    monitored.on('commandStarted', (e: CommandStartedEvent) => sent.push(e.commandName));
    await monitored.connect();

    try {
      await repairWronglyExpiredOrders(monitored, true, { dbName: TEST_DB, log: () => undefined });
    } finally {
      await monitored.close();
    }

    expect(sent.filter(name => !READ_ONLY_COMMANDS.has(name))).toEqual(
      expect.arrayContaining(['update', 'commitTransaction']),
    );
  });

  it('CLI dry run on the local target exits 0 and changes nothing', async () => {
    await seedEligible();
    const before = await snapshot();

    await expect(main([], { DATABASE_URL: uri }, silent)).resolves.toBe(0);

    expect(await snapshot()).toEqual(before);
  });

  it('CLI --execute on the local target needs no remote flags and repairs once', async () => {
    const { orderId, offerId } = await seedEligible();

    await expect(main(['--execute'], { DATABASE_URL: uri }, silent)).resolves.toBe(0);
    await expect(main(['--execute'], { DATABASE_URL: uri }, silent)).resolves.toBe(0);

    expect((await orders().findOne({ _id: orderId }))?.['status']).toBe('picked_up');
    expect((await offers().findOne({ _id: offerId }))?.['reservedQuantity']).toBe(2);
  });
});
