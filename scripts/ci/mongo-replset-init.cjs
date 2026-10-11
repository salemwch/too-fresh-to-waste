/*
 * Turns a fresh `mongod --replSet rs0` into a one-member replica set and waits
 * until it accepts writes. Integration suites need a replica set because the
 * code under test uses `session.withTransaction()`.
 *
 * The member is registered as `localhost:27017`, the way the legacy GitHub
 * job did it, not under the CI service alias. mongod refuses a configuration
 * in which no member resolves to itself, and a service container cannot
 * always resolve its own alias. Clients connect with `directConnection=true`,
 * so they never use the member address.
 *
 * Usage: node scripts/ci/mongo-replset-init.cjs "mongodb://mongo:27017/?directConnection=true"
 */
'use strict';

const { MongoClient } = require('mongodb');

const ALREADY_INITIALIZED = 23;
const DEADLINE_MS = 90_000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function connect(uri, deadline) {
  for (;;) {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 2_000 });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.close().catch(() => undefined);
      if (Date.now() > deadline) throw error;
      await sleep(1_000);
    }
  }
}

async function main() {
  const uri = process.argv[2];
  if (!uri) throw new Error('Pass the MongoDB connection string as the first argument.');

  const deadline = Date.now() + DEADLINE_MS;
  const client = await connect(uri, deadline);
  const admin = client.db('admin');

  try {
    await admin.command({
      replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: 'localhost:27017' }] },
    });
  } catch (error) {
    if (error.code !== ALREADY_INITIALIZED) throw error;
  }

  for (;;) {
    const hello = await admin.command({ hello: 1 });
    if (hello.isWritablePrimary === true) break;
    if (Date.now() > deadline) throw new Error('Replica set rs0 elected no primary in time.');
    await sleep(500);
  }

  await client.close();
  console.log('replica set rs0 is primary');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
