/**
 * Consent across an account's closure, restore and erasure. A closure saves
 * and clears it beside the switches; a restore puts back exactly what was
 * saved; an erasure removes it with its history and the device states. Real:
 * the notifications AdminUserEventsListener on a replica set.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/consent-account-lifecycle
 */
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import { AdminUserEventsListener } from '../listeners/admin-user-events.listener';
import {
  NotificationPreference,
  type NotificationPreferenceDocument,
  NotificationPreferenceSchema,
} from '../schemas/notification-preference.schema';
import {
  NotificationSend,
  type NotificationSendDocument,
  NotificationSendSchema,
} from '../schemas/notification-send.schema';

const MONGO_URI = requireMongoTestUri();
type Json = Record<string, unknown>;

const GRANTED = {
  favoriteBack: {
    status: 'granted',
    source: 'first_save_sheet',
    textVersion: 'sheet-v1',
    updatedAt: new Date('2026-10-01T09:00:00.000Z'),
  },
};
const HISTORY = [
  {
    consent: 'favoriteBack',
    decision: 'granted',
    source: 'first_save_sheet',
    textVersion: 'sheet-v1',
    at: new Date('2026-10-01T09:00:00.000Z'),
  },
];

describe('consent across closure, restore and erasure', () => {
  let connection: Connection;
  let model: Model<NotificationPreferenceDocument>;
  let sends: Model<NotificationSendDocument>;
  let listener: AdminUserEventsListener;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `consent_lifecycle_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    model = connection.model(
      NotificationPreference.name,
      NotificationPreferenceSchema,
    ) as unknown as Model<NotificationPreferenceDocument>;
    await model.init();
    sends = connection.model(
      NotificationSend.name,
      NotificationSendSchema,
    ) as unknown as Model<NotificationSendDocument>;
    listener = new AdminUserEventsListener(model, sends);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await model.collection.deleteMany({});
    await sends.collection.deleteMany({});
  });

  const closed = async (userId: Types.ObjectId, hardDelete = false): Promise<void> => {
    await listener.handleUserDeletedLegacy(
      new AdminUserDeletedEvent(
        userId.toHexString(),
        'admin-1',
        'admin@test.tn',
        hardDelete,
        'test',
      ),
    );
  };
  const restored = async (userId: Types.ObjectId): Promise<void> => {
    await listener.handleUserRestoredLegacy(
      new AdminUserRestoredEvent(userId.toHexString(), 'admin-1', 'admin@test.tn'),
    );
  };
  const seed = async (extra: Json = {}): Promise<Types.ObjectId> => {
    const userId = new Types.ObjectId();
    await model.collection.insertOne({
      userId,
      globalPushEnabled: true,
      globalEmailEnabled: true,
      globalSmsEnabled: false,
      deviceTokens: ['tok-a'],
      deviceState: [{ tokenHash: 'h-a', osPermission: 'granted', updatedAt: new Date() }],
      ...extra,
    });
    return userId;
  };
  const doc = async (userId: Types.ObjectId) =>
    (await model.collection.findOne({ userId })) as Json | null;

  it('a closure clears consent and device states; a restore puts consent back as it was', async () => {
    const userId = await seed({ consents: GRANTED, consentHistory: HISTORY });

    await closed(userId);

    expect(await doc(userId)).toMatchObject({
      preDeletionConsents: GRANTED,
      deviceTokens: [],
      deviceState: [],
      globalPushEnabled: false,
      consentHistory: HISTORY,
    });
    expect(await doc(userId)).not.toHaveProperty('consents');

    await restored(userId);

    const after = await doc(userId);
    expect(after?.['consents']).toEqual(GRANTED);
    expect(after?.['globalPushEnabled']).toBe(true);
    expect(after).not.toHaveProperty('preDeletionConsents');
    expect(after).not.toHaveProperty('preDeletionChannels');
  });

  it('a second closure event keeps the first snapshot', async () => {
    const userId = await seed({ consents: GRANTED });

    await closed(userId);
    await closed(userId);
    await restored(userId);

    expect((await doc(userId))?.['consents']).toEqual(GRANTED);
  });

  it('gives nothing back to an account that never answered', async () => {
    const userId = await seed();

    await closed(userId);
    await restored(userId);

    const after = await doc(userId);
    expect(after).not.toHaveProperty('consents');
    expect(after).not.toHaveProperty('preDeletionConsents');
  });

  it('an erasure removes consent, its history, the snapshot, the device states and the counter', async () => {
    const userId = await seed({
      consents: GRANTED,
      consentHistory: HISTORY,
      promotionalDay: '2026-10-29',
      promotionalSends: [new Types.ObjectId(), new Types.ObjectId()],
    });

    await closed(userId, true);

    const after = await doc(userId);
    for (const field of [
      'consents',
      'consentHistory',
      'preDeletionConsents',
      'deviceState',
      'promotionalDay',
      'promotionalSends',
    ]) {
      expect(after).not.toHaveProperty(field);
    }
    expect(after).toMatchObject({ globalPushEnabled: false, deviceTokens: [] });
  });

  it('a restore without a closure snapshot changes nothing', async () => {
    const userId = await seed({ consents: GRANTED });

    await restored(userId);

    expect((await doc(userId))?.['consents']).toEqual(GRANTED);
  });

  it("an erasure removes the person's sends and nobody else's; a closure keeps them", async () => {
    const closedOnly = await seed();
    const erased = await seed();
    const bystander = new Types.ObjectId();
    const row = (userId: Types.ObjectId) => ({
      type: 'favorite_back',
      userId,
      offerId: new Types.ObjectId(),
      sendKey: `favorite_back:${userId.toHexString()}:x:2026-10-29`,
      holdsKey: true,
      status: 'sent',
      dueAt: new Date(),
      devices: [],
    });
    await sends.collection.insertMany([row(closedOnly), row(erased), row(bystander)]);

    await closed(closedOnly);
    await closed(erased, true);

    expect(await sends.collection.countDocuments({ userId: closedOnly })).toBe(1);
    expect(await sends.collection.countDocuments({ userId: erased })).toBe(0);
    expect(await sends.collection.countDocuments({ userId: bystander })).toBe(1);
  });
});
