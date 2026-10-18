/**
 * MongoPoolStats against a real replica set (.claude/work/backend-cpu-bursts.md T1).
 *
 * The metrics job and the pool health check read `topology.s.pool`, which
 * driver 6 does not have, so the job ran `serverStatus()` every 30 seconds and
 * the health check always skipped. They now read a count kept from the
 * driver's pool events. These cases prove the count is true (against the
 * driver's own pools, read here as ground truth) and that publishing it sends
 * nothing to the database.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { type Connection } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { PrometheusMetricsService } from '../../common/services/prometheus-metrics.service';
import { DatabaseMetricsScheduler } from '../../health/database-metrics.scheduler';
import { MongoPoolStats } from '../mongo-pool-stats';

const MONGO_URI = requireMongoTestUri();

interface DriverPool {
  totalConnectionCount: number;
  pendingConnectionCount: number;
}

/** The driver's own pools: private, read only here, as the ground truth. */
const driverPools = (connection: Connection): DriverPool[] => {
  const topology = (
    connection.getClient() as unknown as {
      topology: { s: { servers: Map<string, { pool: DriverPool }> } };
    }
  ).topology;
  return [...topology.s.servers.values()].map(server => server.pool);
};
/** Established connections: the driver's total also counts ones still opening. */
const driverTotal = (connection: Connection): number =>
  driverPools(connection).reduce(
    (sum, pool) => sum + pool.totalConnectionCount - pool.pendingConnectionCount,
    0,
  );

const waitFor = async (predicate: () => boolean, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`condition not met in time: ${predicate.toString()}`);
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
};

/** Created and attached the way AppModule's onConnectionCreate does it. */
const openCounted = async (
  options: mongoose.ConnectOptions,
): Promise<{ connection: Connection; stats: MongoPoolStats }> => {
  const stats = new MongoPoolStats();
  const connection = mongoose.createConnection(MONGO_URI, options);
  stats.attach(connection.getClient());
  await connection.asPromise();
  return { connection, stats };
};

describe('MongoPoolStats (real replica set)', () => {
  const open: Connection[] = [];
  afterEach(async () => {
    await Promise.all(
      open.splice(0).map(async connection => {
        await connection.close();
      }),
    );
  });

  it('reports nothing before it is attached', () => {
    expect(new MongoPoolStats().snapshot()).toBeNull();
  });

  it('counts the connections the pool opens, as the driver does', async () => {
    const { connection, stats } = await openCounted({ minPoolSize: 3, maxPoolSize: 10 });
    open.push(connection);

    await waitFor(() => driverTotal(connection) >= 3);
    await waitFor(() => stats.snapshot()?.total === driverTotal(connection));

    expect(stats.snapshot()).toEqual({
      total: driverTotal(connection),
      inUse: 0,
      available: driverTotal(connection),
      maxInUsePerServer: 0,
    });
  });

  it('counts a connection as in use during every real command, and frees it after', async () => {
    const { connection, stats } = await openCounted({
      minPoolSize: 0,
      maxPoolSize: 10,
      monitorCommands: true,
    });
    open.push(connection);
    const collection = connection.collection('pool_stats_probe');

    // The driver emits commandStarted on a checked-out connection, so the
    // count must show at least one in use at that moment, for every command.
    // (Exact concurrent counts are replayed in mongo-pool-stats.spec.ts; holding
    // connections open server-side would need $where, which the SAST gate bans.)
    const inUseDuringCommands: number[] = [];
    connection.getClient().on('commandStarted', () => {
      inUseDuringCommands.push(stats.snapshot()?.inUse ?? 0);
    });

    await collection.insertOne({ probe: true });
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        const documents = await collection.find({ probe: true }).toArray();
        return documents;
      }),
    );

    expect(inUseDuringCommands.length).toBeGreaterThanOrEqual(5);
    expect(Math.min(...inUseDuringCommands)).toBeGreaterThanOrEqual(1);
    expect(stats.snapshot()?.inUse).toBe(0);
    expect(stats.snapshot()?.total).toBe(driverTotal(connection));

    await collection.drop();
  });

  it('subtracts connections the pool closes', async () => {
    const { connection, stats } = await openCounted({ minPoolSize: 2, maxPoolSize: 10 });
    await waitFor(() => (stats.snapshot()?.total ?? 0) >= 2);

    await connection.close();

    expect(stats.snapshot()?.total).toBe(0);
    expect(stats.snapshot()?.available).toBe(0);
  });

  it('follows the client a retried connect creates, not the dead first one', async () => {
    const stats = new MongoPoolStats();
    // First attempt: nothing listens on port 1, as when the database is down at boot.
    const failed = mongoose.createConnection('mongodb://127.0.0.1:1/x', {
      serverSelectionTimeoutMS: 200,
    });
    stats.attach(failed.getClient());
    await expect(failed.asPromise()).rejects.toThrow();
    await failed.close();

    // @nestjs/mongoose retries with a new connection, attached the same way.
    const retried = mongoose.createConnection(MONGO_URI, { minPoolSize: 2, maxPoolSize: 10 });
    stats.attach(retried.getClient());
    await retried.asPromise();
    open.push(retried);

    await waitFor(() => driverTotal(retried) >= 2);
    await waitFor(() => stats.snapshot()?.total === driverTotal(retried));
    expect(stats.snapshot()?.total).toBeGreaterThanOrEqual(2);
  });

  it('publishes the pool without sending any command to the database', async () => {
    const { connection, stats } = await openCounted({
      minPoolSize: 2,
      maxPoolSize: 10,
      monitorCommands: true,
    });
    open.push(connection);
    await waitFor(() => (stats.snapshot()?.total ?? 0) >= 2);

    const commands: string[] = [];
    connection.getClient().on('commandStarted', event => commands.push(event.commandName));
    const updateDatabaseConnectionPool = jest.fn();
    const scheduler = new DatabaseMetricsScheduler(stats, {
      updateDatabaseConnectionPool,
    } as unknown as PrometheusMetricsService);

    scheduler.collectPoolMetrics();
    await new Promise(resolve => setTimeout(resolve, 200));

    expect(commands).toEqual([]);
    const snapshot = stats.snapshot();
    expect(updateDatabaseConnectionPool).toHaveBeenCalledWith(
      snapshot?.inUse,
      snapshot?.available,
      snapshot?.total,
    );
  });
});
