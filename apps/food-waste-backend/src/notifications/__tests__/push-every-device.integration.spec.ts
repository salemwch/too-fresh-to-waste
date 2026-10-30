/**
 * A push reaches every device a user registered (the 10 most recent), with a
 * result per device: dead tokens are pruned while the devices that accepted
 * keep their result. Real: PushNotificationService,
 * NotificationPreferencesService and their collection on a replica set.
 * Stubbed: FCM itself (getMessaging().send, the provider boundary, as in
 * season-winner-notice.integration.spec.ts).
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/push-every-device
 */
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { NOTIFICATION_DEVICE_TOKENS_MAX } from '../../common/constants/document-limits.constant';
import { NotificationFailure } from '../notifications.constants';
import {
  NotificationPreference,
  type NotificationPreferenceDocument,
  NotificationPreferenceSchema,
} from '../schemas/notification-preference.schema';
import { NotificationPreferencesService } from '../services/notification-preferences.service';
import { PushNotificationService } from '../services/push-notification.service';
import { hashToken } from '../utils/push-device-result.util';

import type { TokenMessage } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: () => ({ send: mockFcmSend }),
}));

const MONGO_URI = requireMongoTestUri();
const fcm = (code: string) => Object.assign(new Error(code), { code });
const PAYLOAD = { title: 'Your saved bag is back', body: 'Only 3 left' };
/** The FCM stub's answer per token: a string is a message id, an Error is a rejection. */
const answering = (byToken: (token: string) => string | Error) => async (message: TokenMessage) => {
  await Promise.resolve();
  const answer = byToken(message.token);
  if (answer instanceof Error) {
    throw answer;
  }
  return answer;
};
const quietLogger = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

describe('a push to every device', () => {
  let connection: Connection;
  let preferencesModel: Model<NotificationPreferenceDocument>;
  let firebaseReady: boolean;
  let push: PushNotificationService;
  let preferences: NotificationPreferencesService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `push_every_device_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    preferencesModel = connection.model(
      NotificationPreference.name,
      NotificationPreferenceSchema,
    ) as unknown as Model<NotificationPreferenceDocument>;
    // Production builds the schema's indexes in the release step; the unique
    // userId one is what two first registrations race against.
    await preferencesModel.init();
    push = Object.create(PushNotificationService.prototype) as PushNotificationService;
    Object.assign(push, {
      preferencesModel,
      firebaseAdminService: { isInitialized: () => firebaseReady },
      logger: quietLogger(),
    });
    preferences = Object.create(
      NotificationPreferencesService.prototype,
    ) as NotificationPreferencesService;
    Object.assign(preferences, { preferencesModel, logger: quietLogger() });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    firebaseReady = true;
    mockFcmSend.mockReset();
    await preferencesModel.collection.deleteMany({});
  });

  async function userWith(tokens: string[]): Promise<string> {
    const userId = new Types.ObjectId();
    await preferencesModel.collection.insertOne({ userId, deviceTokens: tokens } as never);
    return userId.toHexString();
  }

  const storedTokens = async (userId: string): Promise<string[]> => {
    const doc = (await preferencesModel.collection.findOne({
      userId: new Types.ObjectId(userId),
    } as never)) as unknown as { deviceTokens: string[] };
    return doc.deviceTokens;
  };

  /**
   * dispatch does not await the prune of a dead token (it must not hold the
   * push back), so the $pull commits some time after dispatch returns. Re-read
   * the stored tokens until they differ from `before` or `withinMs` pass.
   */
  const tokensOnceChanged = async (
    userId: string,
    before: string[],
    withinMs = 2000,
  ): Promise<string[]> => {
    const deadline = Date.now() + withinMs;
    let current = await storedTokens(userId);
    while (current.join() === before.join() && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
      current = await storedTokens(userId);
    }
    return current;
  };

  /** The next read of a user's tokens fails (the dispatch's `findOne().select().exec()`). */
  const failTokenRead = (error: Error) =>
    jest.spyOn(preferencesModel, 'findOne').mockImplementationOnce((() => ({
      select: () => ({
        exec: async () => {
          await Promise.resolve();
          throw error;
        },
      }),
    })) as never);

  const rowOf = async (userId: string) => {
    const row = await preferencesModel.collection.findOne({
      userId: new Types.ObjectId(userId),
    } as never);
    return row;
  };

  const sentTo = (): string[] => mockFcmSend.mock.calls.map(([message]) => message.token).sort();

  it('sends once to each of three devices and reports each', async () => {
    const userId = await userWith(['t1', 't2', 't3']);
    mockFcmSend.mockImplementation(answering(token => `msg-${token}`));

    const devices = await push.dispatch({ userId }, PAYLOAD);

    expect(sentTo()).toEqual(['t1', 't2', 't3']);
    expect(devices).toEqual(
      ['t1', 't2', 't3'].map(token => ({
        tokenHash: hashToken(token),
        result: 'accepted',
        fcmMessageId: `msg-${token}`,
      })),
    );
  });

  it('prunes a dead token and keeps the result of the device that accepted', async () => {
    const userId = await userWith(['dead', 'live']);
    mockFcmSend.mockImplementation(
      answering(token =>
        token === 'dead' ? fcm('messaging/registration-token-not-registered') : 'msg-live',
      ),
    );

    const devices = await push.dispatch({ userId }, PAYLOAD);

    expect(devices.map(device => device.result)).toEqual(['invalid', 'accepted']);
    expect(await tokensOnceChanged(userId, ['dead', 'live'])).toEqual(['live']);
  });

  it("prunes a dead token's device state in the same write, so it cannot outlive the token", async () => {
    const userId = new Types.ObjectId();
    await preferencesModel.collection.insertOne({
      userId,
      deviceTokens: ['dead', 'live'],
      deviceState: ['dead', 'live'].map(token => ({
        tokenHash: hashToken(token),
        osPermission: 'granted',
        updatedAt: new Date(),
      })),
    } as never);
    mockFcmSend.mockImplementation(
      answering(token =>
        token === 'dead' ? fcm('messaging/registration-token-not-registered') : 'msg-live',
      ),
    );

    await push.dispatch({ userId: userId.toHexString() }, PAYLOAD);

    expect(await tokensOnceChanged(userId.toHexString(), ['dead', 'live'])).toEqual(['live']);
    const states = ((await rowOf(userId.toHexString()))?.['deviceState'] ?? []) as {
      tokenHash: string;
    }[];
    expect(states.map(state => state.tokenHash)).toEqual([hashToken('live')]);
  });

  it('a transient or ambiguous device is reported, and its token kept', async () => {
    const userId = await userWith(['busy', 'lost']);
    mockFcmSend.mockImplementation(
      answering(token =>
        token === 'busy' ? fcm('messaging/server-unavailable') : new Error('socket hang up'),
      ),
    );

    const devices = await push.dispatch({ userId }, PAYLOAD);

    expect(devices.map(device => device.result)).toEqual(['transient', 'ambiguous']);
    // Nothing to wait for: a prune, were there one, starts before dispatch
    // returns, so a short window is enough to see it did not happen.
    expect(await tokensOnceChanged(userId, ['busy', 'lost'], 300)).toEqual(['busy', 'lost']);
  });

  it('goes to the 10 most recent of a record holding more', async () => {
    const tokens = Array.from(
      { length: NOTIFICATION_DEVICE_TOKENS_MAX + 2 },
      (_, i) => `t${String(i).padStart(2, '0')}`,
    );
    const userId = await userWith(tokens);
    mockFcmSend.mockResolvedValue('m');

    await push.dispatch({ userId }, PAYLOAD);

    expect(sentTo()).toEqual(tokens.slice(2));
  });

  it('sends only to the devices it is given, a device registered since included', async () => {
    const userId = await userWith(['t1', 't2', 't3']);
    mockFcmSend.mockResolvedValue('m');

    // t3 stands for a device registered after the caller chose its devices.
    await push.dispatch({ userId }, PAYLOAD, {
      onlyTokenHashes: new Set([hashToken('t2'), hashToken('t1')]),
    });

    expect(sentTo()).toEqual(['t1', 't2']);
  });

  it('an allow-list never adds a device the user no longer has', async () => {
    const userId = await userWith(['t1']);
    mockFcmSend.mockResolvedValue('m');

    const devices = await push.dispatch({ userId }, PAYLOAD, {
      onlyTokenHashes: new Set([hashToken('t1'), hashToken('gone')]),
    });

    expect(sentTo()).toEqual(['t1']);
    expect(devices.map(device => device.tokenHash)).toEqual([hashToken('t1')]);
  });

  it('a device FCM does not answer within the timeout may have shown it; the others keep their answer', async () => {
    const userId = await userWith(['slow', 'fast']);
    mockFcmSend.mockImplementation(async message => {
      await Promise.resolve();
      if (message.token === 'slow') {
        return new Promise<string>(() => undefined);
      }
      return 'msg-fast';
    });

    const devices = await push.dispatch({ userId }, PAYLOAD, { timeoutMs: 20 });

    expect(devices).toEqual([
      {
        tokenHash: hashToken('slow'),
        result: 'ambiguous',
        errorMessage: 'No answer from FCM within 20 ms',
      },
      { tokenHash: hashToken('fast'), result: 'accepted', fcmMessageId: 'msg-fast' },
    ]);
  });

  it('without a timeout, an answer that takes a while is still waited for', async () => {
    const userId = await userWith(['t1']);
    mockFcmSend.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 40));
      return 'msg-late';
    });

    const devices = await push.dispatch({ userId }, PAYLOAD);

    expect(devices).toEqual([
      { tokenHash: hashToken('t1'), result: 'accepted', fcmMessageId: 'msg-late' },
    ]);
  });

  /**
   * Two overlapping registrations of one token could store it twice (the old
   * read-then-push), and rows written that way are still stored. A device is
   * sent to once, and its token appears once in the results.
   */
  it('a token stored twice is sent to once, at its most recent place', async () => {
    const userId = await userWith(['t1', 't2', 't1']);
    mockFcmSend.mockImplementation(answering(token => `msg-${token}`));

    const devices = await push.dispatch({ userId }, PAYLOAD);

    expect(mockFcmSend.mock.calls.map(([message]) => message.token)).toEqual(['t2', 't1']);
    expect(devices).toEqual(
      ['t2', 't1'].map(token => ({
        tokenHash: hashToken(token),
        result: 'accepted',
        fcmMessageId: `msg-${token}`,
      })),
    );
  });

  it('repeats are dropped before the cap, so the cap counts devices, not copies', async () => {
    const devices = Array.from({ length: NOTIFICATION_DEVICE_TOKENS_MAX }, (_, i) => `t${i}`);
    // 10 devices, the last one stored three times: 12 entries, the first two
    // of which a cut applied before the repeats were dropped would lose.
    const userId = await userWith([...devices, devices[9] ?? '', devices[9] ?? '']);
    mockFcmSend.mockResolvedValue('m');

    await push.dispatch({ userId }, PAYLOAD);

    expect(sentTo()).toEqual([...devices].sort());
  });

  it('a user with no device gets no send and an empty result', async () => {
    const userId = await userWith([]);
    await expect(push.dispatch({ userId }, PAYLOAD)).resolves.toEqual([]);
    expect(mockFcmSend).not.toHaveBeenCalled();
  });

  it('a dispatch that cannot start rejects before anything is sent', async () => {
    const userId = await userWith(['t1']);
    firebaseReady = false;

    await expect(push.dispatch({ userId }, PAYLOAD)).rejects.toThrow();
    expect(mockFcmSend).not.toHaveBeenCalled();
  });

  it('a dispatch whose tokens cannot be read rejects before anything is sent', async () => {
    const userId = await userWith(['t1']);
    const read = failTokenRead(new Error('read failed'));

    try {
      await expect(push.dispatch({ userId }, PAYLOAD)).rejects.toThrow('read failed');
    } finally {
      read.mockRestore();
    }
    expect(mockFcmSend).not.toHaveBeenCalled();
  });

  it('a tag sets the Android tag and the APNs collapse id; the channel can be named', async () => {
    const userId = await userWith(['t1']);
    mockFcmSend.mockResolvedValue('m');

    await push.dispatch({ userId }, PAYLOAD, { tag: 'send-1', channelId: 'offers' });

    const [message] = mockFcmSend.mock.calls[0] ?? [];
    expect(message?.android?.notification).toMatchObject({ tag: 'send-1', channelId: 'offers' });
    expect(message?.apns?.headers).toEqual({ 'apns-collapse-id': 'send-1' });
  });

  describe('the legacy send', () => {
    it('keeps its message: no tag, the old channel, no APNs headers', async () => {
      const userId = await userWith(['t1']);
      mockFcmSend.mockResolvedValue('m');

      await push.send(PAYLOAD, { userId });

      const [message] = mockFcmSend.mock.calls[0] ?? [];
      expect(message?.android?.notification).toMatchObject({
        channelId: 'food_waste_notifications',
      });
      expect(message?.android?.notification).not.toHaveProperty('tag');
      expect(message?.apns).not.toHaveProperty('headers');
    });

    it('succeeds when one of two devices accepts', async () => {
      const userId = await userWith(['dead', 'live']);
      mockFcmSend.mockImplementation(
        answering(token =>
          token === 'dead' ? fcm('messaging/invalid-registration-token') : 'msg-live',
        ),
      );

      await expect(push.send(PAYLOAD, { userId })).resolves.toEqual({
        success: true,
        messageId: 'msg-live',
        deliveryStatus: 'sent',
      });
    });

    it('fails when no device accepts, so its Bull retry still runs', async () => {
      const userId = await userWith(['t1']);
      mockFcmSend.mockRejectedValue(new Error('socket hang up'));

      await expect(push.send(PAYLOAD, { userId })).resolves.toEqual({
        success: false,
        error: 'socket hang up',
      });
    });

    it('answers PUSH_UNAVAILABLE, as before, when Firebase is not set up', async () => {
      const userId = await userWith(['t1']);
      firebaseReady = false;

      await expect(push.send(PAYLOAD, { userId })).resolves.toEqual({
        success: false,
        error: NotificationFailure.PUSH_UNAVAILABLE,
      });
    });

    it('fails with the read error when the tokens cannot be read, so its retry runs', async () => {
      const userId = await userWith(['t1']);
      const read = failTokenRead(new Error('read failed'));

      try {
        await expect(push.send(PAYLOAD, { userId })).resolves.toEqual({
          success: false,
          error: 'read failed',
        });
      } finally {
        read.mockRestore();
      }
      expect(mockFcmSend).not.toHaveBeenCalled();
    });
  });

  describe('registration keeps the 10 most recent tokens', () => {
    it('adds a new token at the end', async () => {
      const userId = await userWith(['a', 'b']);
      await preferences.addDeviceToken(userId, 'c');
      expect(await storedTokens(userId)).toEqual(['a', 'b', 'c']);
    });

    it('moves a re-registered token to the end without a duplicate', async () => {
      const userId = await userWith(['a', 'b', 'c']);
      await preferences.addDeviceToken(userId, 'a');
      expect(await storedTokens(userId)).toEqual(['b', 'c', 'a']);
    });

    it('drops the oldest when an 11th arrives', async () => {
      const userId = await userWith(
        Array.from({ length: NOTIFICATION_DEVICE_TOKENS_MAX }, (_, i) => `t${i}`),
      );
      await preferences.addDeviceToken(userId, 'new');
      const stored = await storedTokens(userId);
      expect(stored).toHaveLength(NOTIFICATION_DEVICE_TOKENS_MAX);
      expect(stored[0]).toBe('t1');
      expect(stored.at(-1)).toBe('new');
    });

    it('stores a token that looks like a field path as text', async () => {
      const userId = await userWith([]);
      await preferences.addDeviceToken(userId, '$userId');
      expect(await storedTokens(userId)).toEqual(['$userId']);
    });

    it('creates the preferences of a user who has none, with the token', async () => {
      const userId = new Types.ObjectId().toHexString();
      await preferences.addDeviceToken(userId, 'first');
      expect(await storedTokens(userId)).toEqual(['first']);
    });

    it('two first registrations at once both succeed and both tokens are kept', async () => {
      // The unique userId index decides which request creates the row; the
      // other meets E11000 and must carry on, not answer 500. Twenty users so
      // the two creates overlap for some of them whatever the timing.
      const userIds = Array.from({ length: 20 }, () => new Types.ObjectId().toHexString());

      const answers = await Promise.allSettled(
        userIds.flatMap((userId, i) => [
          preferences.addDeviceToken(userId, `phone-${i}`),
          preferences.addDeviceToken(userId, `tablet-${i}`),
        ]),
      );

      expect(answers.filter(answer => answer.status === 'rejected')).toEqual([]);
      for (const [i, userId] of userIds.entries()) {
        expect([...(await storedTokens(userId))].sort()).toEqual([`phone-${i}`, `tablet-${i}`]);
      }
      expect(await preferencesModel.countDocuments({})).toBe(userIds.length);
    });

    it('a failure to create the row that is not a duplicate is not swallowed', async () => {
      const userId = new Types.ObjectId().toHexString();
      const ensure = jest
        .spyOn(preferences, 'ensurePreferences')
        .mockRejectedValueOnce(new Error('connection lost'));

      try {
        await expect(preferences.addDeviceToken(userId, 'first')).rejects.toThrow(
          'connection lost',
        );
        expect(await preferencesModel.countDocuments({})).toBe(0);
      } finally {
        ensure.mockRestore();
      }
    });
  });

  describe('removing a token (sign-out)', () => {
    it('removes every copy of a token stored twice, so no copy keeps receiving pushes', async () => {
      const userId = await userWith(['t1', 't2', 't1']);

      await preferences.removeDeviceToken(userId, 't1');

      expect(await storedTokens(userId)).toEqual(['t2']);
      mockFcmSend.mockResolvedValue('m');
      await push.dispatch({ userId }, PAYLOAD);
      expect(sentTo()).toEqual(['t2']);
    });

    it('creates no preferences row for a user who has none', async () => {
      const userId = new Types.ObjectId().toHexString();

      await preferences.removeDeviceToken(userId, 't1');

      expect(await preferencesModel.countDocuments({})).toBe(0);
    });

    it('leaves a token the user does not hold, and every other user, alone', async () => {
      // Their row is stored first: a removal that did not name the user would
      // reach it first.
      const theirs = await userWith(['t1', 't3']);
      const mine = await userWith(['t1', 't2']);

      const untouched = await rowOf(mine);
      await preferences.removeDeviceToken(mine, 'unknown');
      expect(await rowOf(mine)).toEqual(untouched);

      await preferences.removeDeviceToken(mine, 't1');
      expect(await storedTokens(mine)).toEqual(['t2']);
      expect(await storedTokens(theirs)).toEqual(['t1', 't3']);
    });
  });

  /**
   * A phone that signs in as another user can stay in the previous user's
   * list: the sign-out call that removes it is best effort (no access token,
   * a failed request, a session that expired). A push to that user would then
   * show on someone else's phone, so registering a token releases it from
   * everyone else.
   */
  describe('a token belongs to one user at a time', () => {
    const newUser = () => new Types.ObjectId().toHexString();

    it.each(['phone-token', '$userId'])(
      'registering %s as another user takes it out of the first one, and a push to them no longer reaches it',
      async token => {
        const [a, b] = [newUser(), newUser()];
        await preferences.addDeviceToken(a, token);

        await preferences.addDeviceToken(b, token);

        expect(await storedTokens(b)).toEqual([token]);
        expect(await storedTokens(a)).toEqual([]);
        mockFcmSend.mockResolvedValue('m');
        await expect(push.dispatch({ userId: a }, PAYLOAD)).resolves.toEqual([]);
        expect(mockFcmSend).not.toHaveBeenCalled();
      },
    );

    it('leaves the first user their other devices, and a push to them reaches only those', async () => {
      const [a, b] = [newUser(), newUser()];
      await preferences.addDeviceToken(a, 'a-phone');
      await preferences.addDeviceToken(a, 'shared');
      await preferences.addDeviceToken(a, 'a-tablet');

      await preferences.addDeviceToken(b, 'shared');

      expect(await storedTokens(a)).toEqual(['a-phone', 'a-tablet']);
      mockFcmSend.mockResolvedValue('m');
      await push.dispatch({ userId: a }, PAYLOAD);
      expect(sentTo()).toEqual(['a-phone', 'a-tablet']);
    });

    it('registering it again as the second user changes nothing for the first', async () => {
      const [a, b] = [newUser(), newUser()];
      await preferences.addDeviceToken(a, 'a-phone');
      await preferences.addDeviceToken(a, 'shared');
      await preferences.addDeviceToken(b, 'shared');
      const firstRow = await rowOf(a);

      await preferences.addDeviceToken(b, 'shared');

      expect(await rowOf(a)).toEqual(firstRow);
      expect(await storedTokens(b)).toEqual(['shared']);
    });

    it('re-registering a token the user already holds never takes it out of their own row', async () => {
      // The release must skip the owner: were it to pull the token from their
      // row first, a push sent between the two writes would miss that device.
      const b = await userWith(['shared', 'b-phone']);
      const rowAtUpdate: string[][] = [];
      const update = preferencesModel.findOneAndUpdate.bind(preferencesModel);
      const spy = jest.spyOn(preferencesModel, 'findOneAndUpdate').mockImplementation(((
        ...args: Parameters<typeof update>
      ) => {
        const query = update(...args);
        // ensurePreferences also upserts through findOneAndUpdate; only the registration's
        // pipeline update (an array) is the write whose timing this case watches.
        if (!Array.isArray(args[1])) {
          return query;
        }
        const exec = query.exec.bind(query);
        query.exec = (async () => {
          rowAtUpdate.push(await storedTokens(b));
          return exec();
        }) as typeof query.exec;
        return query;
      }) as never);

      try {
        await preferences.addDeviceToken(b, 'shared');
      } finally {
        spy.mockRestore();
      }

      expect(rowAtUpdate).toEqual([['shared', 'b-phone']]);
      expect(await storedTokens(b)).toEqual(['b-phone', 'shared']);
    });

    it('finds the other holders through the deviceTokens index, not a collection scan', async () => {
      await Promise.all(
        Array.from({ length: 30 }, async () => {
          await preferences.addDeviceToken(newUser(), `t-${newUser()}`);
        }),
      );
      const release = jest.spyOn(preferencesModel, 'updateMany');
      let filter: unknown;
      try {
        await preferences.addDeviceToken(newUser(), 'shared');
        filter = release.mock.calls[0]?.[0];
      } finally {
        release.mockRestore();
      }

      const explain = (await preferencesModel.collection
        .find(filter as never)
        .explain('queryPlanner')) as { queryPlanner: { winningPlan: unknown } };

      // The winning plan, not the whole explain: a rejected plan that names
      // the index would otherwise pass beside a winning collection scan.
      expect(JSON.stringify(explain.queryPlanner.winningPlan)).toContain(
        '"indexName":"deviceTokens_1"',
      );
    });
  });
});
