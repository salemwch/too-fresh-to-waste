/**
 * Migrations 20261122-01 (notifications filed by trigger) and 20261122-02
 * (security switches removed), on a real replica set.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/notification-preference-migrations
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  NotificationChannel,
  NotificationTrigger,
} from '../../notifications/types/notification.types';
import { updateInBatches } from '../batched-update';
import { MIGRATIONS } from '../migrations';
import { notificationsFiledByTrigger } from '../migrations/20261122-01-notifications-filed-by-trigger';
import { unsetUnreadSwitches } from '../migrations/20261122-02-unset-unread-switches';
import type { Migration } from '../migrations/migration';

describe('Migrations 20261122-01 / -02 (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_pref_migrations_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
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
  const run = async (migration: Migration): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await migration.up({ db: connection.db, connection, log: m => logs.push(m) });
  };

  it('both are registered, in order, one after the other', () => {
    const first = MIGRATIONS.indexOf(notificationsFiledByTrigger);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(MIGRATIONS[first + 1]).toBe(unsetUnreadSwitches);
  });

  describe('20261122-01 notifications filed by trigger', () => {
    const record = async (trigger: string, channel: string): Promise<Types.ObjectId> => {
      const _id = new Types.ObjectId();
      await collection('notifications').insertOne({ _id, trigger, channel, title: 't', body: 'b' });
      return _id;
    };
    const channelOf = async (id: Types.ObjectId): Promise<unknown> =>
      (await collection('notifications').findOne({ _id: id }))?.['channel'];

    it('files the old admin fallback and the old offers job alert under their channels', async () => {
      const pickupReady = await record(NotificationTrigger.PICKUP_READY, NotificationChannel.ADMIN);
      const suspended = await record(
        NotificationTrigger.USER_STATUS_SUSPENDED,
        NotificationChannel.ADMIN,
      );
      const job = await record(
        NotificationTrigger.DRIVER_NEW_ORDER_NEARBY,
        NotificationChannel.OFFERS,
      );
      const right = await record(
        NotificationTrigger.ORDER_CONFIRMED,
        NotificationChannel.ORDER_UPDATES,
      );

      await run(notificationsFiledByTrigger);

      expect(await channelOf(pickupReady)).toBe(NotificationChannel.ORDER_UPDATES);
      expect(await channelOf(suspended)).toBe(NotificationChannel.SECURITY);
      expect(await channelOf(job)).toBe(NotificationChannel.DRIVER_JOBS);
      expect(await channelOf(right)).toBe(NotificationChannel.ORDER_UPDATES);
      expect(logs.at(-1)).toContain('3 record(s)');
    });

    it('leaves a record whose trigger has no channel as it is', async () => {
      const unknown = await record('not_a_trigger', NotificationChannel.ADMIN);

      await run(notificationsFiledByTrigger);

      expect(await channelOf(unknown)).toBe(NotificationChannel.ADMIN);
    });

    it('a rerun changes nothing', async () => {
      await record(NotificationTrigger.PICKUP_READY, NotificationChannel.ADMIN);
      await run(notificationsFiledByTrigger);

      await run(notificationsFiledByTrigger);

      expect(logs.at(-1)).toContain('0 record(s)');
    });
  });

  describe('20261122-02 unread switches removed', () => {
    const row = async (channels: Record<string, unknown>): Promise<Types.ObjectId> => {
      const userId = new Types.ObjectId();
      await collection('notification_preferences').insertOne({ userId, channels });
      return userId;
    };
    const channelsOf = async (userId: Types.ObjectId): Promise<unknown> =>
      (await collection('notification_preferences').findOne({ userId }))?.['channels'];

    it('removes the security switches and keeps every other category', async () => {
      const userId = await row({
        security: { push: false, email: true, sms: true },
        offers: { push: false, email: false, sms: false },
      });

      await run(unsetUnreadSwitches);

      expect(await channelsOf(userId)).toEqual({
        offers: { push: false, email: false, sms: false },
      });
      expect(logs.find(line => line.includes('security'))).toContain('1 row(s)');
    });

    it('removes a category entry that is not an object, so a switch can be written into it', async () => {
      const userId = await row({
        offers: null,
        marketing: 'off',
        order_updates: { push: false, email: true, sms: false },
      });

      await run(unsetUnreadSwitches);

      expect(await channelsOf(userId)).toEqual({
        order_updates: { push: false, email: true, sms: false },
      });
      expect(logs.at(-1)).toContain('2 category');
    });

    it('a rerun changes nothing', async () => {
      await row({ security: { push: true, email: true, sms: true }, offers: null });
      await run(unsetUnreadSwitches);
      logs.length = 0;

      await run(unsetUnreadSwitches);

      expect(logs).toEqual([
        expect.stringContaining('0 row(s)'),
        expect.stringContaining('0 category'),
      ]);
    });
  });

  describe('updateInBatches', () => {
    it('writes every match a batch at a time, and stops when nothing is left', async () => {
      const docs = collection('docs');
      await docs.insertMany(Array.from({ length: 7 }, (_, i) => ({ i, done: false })));

      const changed = await updateInBatches(docs, { done: false }, { $set: { done: true } }, 3);

      expect(changed).toBe(7);
      expect(await docs.countDocuments({ done: false })).toBe(0);
    });

    it('ends a run whose update does not take documents out of the filter', async () => {
      const docs = collection('docs');
      await docs.insertMany([{ done: false }, { done: false }]);

      const changed = await updateInBatches(docs, { done: false }, { $set: { done: false } }, 1);

      expect(changed).toBe(0);
    });
  });
});
