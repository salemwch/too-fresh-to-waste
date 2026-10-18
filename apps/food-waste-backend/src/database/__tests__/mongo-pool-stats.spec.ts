/**
 * MongoPoolStats against the exact event sequences driver 6.20 emits.
 *
 * Replayed rather than provoked, because the case that matters is a race: a
 * connection still opening when its pool is closed or cleared. The driver
 * emits `connectionCreated` for it, then destroys it without
 * `connectionClosed` (`ConnectionPool.createConnection`, `close`). Counting
 * `connectionCreated` left it open in the count for good; the real-replica-set
 * spec caught that about once in fifteen runs.
 */

import { EventEmitter } from 'events';

import type { MongoClient } from 'mongodb';

import { MongoPoolStats } from '../mongo-pool-stats';

const PRIMARY = 'db-0:27017';
const SECONDARY = 'db-1:27017';

const fakeClient = () => {
  const emitter = new EventEmitter();
  const emit = (event: string, connectionId: number, address = PRIMARY) =>
    emitter.emit(event, { address, connectionId });
  return { client: emitter as unknown as MongoClient, emit };
};

describe('MongoPoolStats', () => {
  it('counts a connection once its handshake is done, not when it starts opening', () => {
    const stats = new MongoPoolStats();
    const { client, emit } = fakeClient();
    stats.attach(client);

    emit('connectionCreated', 1);
    expect(stats.snapshot()?.total).toBe(0);

    emit('connectionReady', 1);
    expect(stats.snapshot()?.total).toBe(1);
  });

  it('does not count a connection destroyed while still opening (no closed event)', () => {
    const stats = new MongoPoolStats();
    const { client, emit } = fakeClient();
    stats.attach(client);

    emit('connectionCreated', 1);
    emit('connectionReady', 1);
    emit('connectionCreated', 2); // still opening when the pool closes
    emit('connectionClosed', 1); // close() reports only the established one

    expect(stats.snapshot()).toEqual({ total: 0, inUse: 0, available: 0, maxInUsePerServer: 0 });
  });

  it('ignores a closed event for a connection that failed to open', () => {
    const stats = new MongoPoolStats();
    const { client, emit } = fakeClient();
    stats.attach(client);
    emit('connectionReady', 1);

    emit('connectionCreated', 2);
    emit('connectionClosed', 2); // handshake error path

    expect(stats.snapshot()?.total).toBe(1);
  });

  it('frees a connection closed while checked out', () => {
    const stats = new MongoPoolStats();
    const { client, emit } = fakeClient();
    stats.attach(client);
    emit('connectionReady', 1);
    emit('connectionCheckedOut', 1);

    emit('connectionClosed', 1);

    expect(stats.snapshot()).toMatchObject({ total: 0, inUse: 0 });
  });

  it('is not thrown by a repeated event', () => {
    const stats = new MongoPoolStats();
    const { client, emit } = fakeClient();
    stats.attach(client);

    emit('connectionReady', 1);
    emit('connectionReady', 1);
    emit('connectionCheckedOut', 1);
    emit('connectionCheckedIn', 1);
    emit('connectionCheckedIn', 1);

    expect(stats.snapshot()).toMatchObject({ total: 1, inUse: 0, available: 1 });
  });

  it('reports the busiest server for saturation', () => {
    const stats = new MongoPoolStats();
    const { client, emit } = fakeClient();
    stats.attach(client);
    [1, 2, 3].forEach(id => {
      emit('connectionReady', id);
      emit('connectionCheckedOut', id);
    });
    emit('connectionReady', 4, SECONDARY);
    emit('connectionCheckedOut', 4, SECONDARY);

    expect(stats.snapshot()).toEqual({ total: 4, inUse: 4, available: 0, maxInUsePerServer: 3 });
  });

  it('starts over on a new client and stops listening to the old one', () => {
    const stats = new MongoPoolStats();
    const first = fakeClient();
    const second = fakeClient();
    stats.attach(first.client);
    first.emit('connectionReady', 1);

    stats.attach(second.client);
    first.emit('connectionReady', 2);
    second.emit('connectionReady', 1);

    expect(stats.snapshot()?.total).toBe(1);
  });
});
