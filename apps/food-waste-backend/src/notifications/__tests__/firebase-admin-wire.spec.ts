/**
 * firebase-admin's own code, run on the messages `PushNotificationService`
 * builds, with no network: the real `Messaging.send` (its copy, its
 * validation, its request, its error mapping) over a stubbed `https.request`
 * that answers as FCM does. Every other push spec stubs `getMessaging().send`
 * itself, so none of them would notice the SDK refusing a message we build,
 * or naming a dead browser differently from what `classifyFcmError` reads.
 *
 * The SDK's internals are read through paths resolved from its public entry
 * (its `exports` map hides `lib/*`). Those paths hold for the pinned 14.5.1
 * only: the first case fails on any other version, which is the signal to
 * re-check `validateMessage` and the UNREGISTERED mapping (`lib/messaging/
 * messaging-errors-internal.js`, `lib/messaging/error.js`) by hand.
 */
import { EventEmitter } from 'events';
import { readFileSync } from 'fs';
import https from 'https';
import { dirname, join } from 'path';
import { PassThrough } from 'stream';

import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { Types } from 'mongoose';

import { PushNotificationService } from '../services/push-notification.service';
import type { NotificationPayload } from '../types/notification.types';
import {
  classifyFcmError,
  hashToken,
  type PushDispatchOptions,
} from '../utils/push-device-result.util';

import type { FidMessage, Message, TokenMessage } from 'firebase-admin/messaging';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'http';

const PINNED_VERSION = '14.5.1';
const MESSAGING_DIR = dirname(require.resolve('firebase-admin/messaging'));
const { validateMessage } = require(join(MESSAGING_DIR, 'messaging-internal.js')) as {
  validateMessage(message: Message): void;
};

type Json = Record<string, unknown>;
const LINK = 'https://toofreshtowaste.com/fr/merchant/orders/o1';
const ORDER: NotificationPayload = {
  title: 'Nouvelle commande n° ORD-1',
  body: 'Articles à préparer : 3.',
  clickAction: LINK,
  tag: 'order-o1',
  urgent: true,
  data: { orderId: 'o1', trigger: 'merchant_new_order' },
};
const PLAIN: NotificationPayload = { title: 'Hello', body: 'World' };

/** FCM's answer to the next request, and every request the SDK made. */
let answer: { status: number; body: Json };
let wire: Array<{ host: string | null | undefined; path: string | null | undefined; body: Json }>;

/** An answer as FCM v1 words a dead address (UNREGISTERED, HTTP 404). */
const UNREGISTERED = {
  status: 404,
  body: {
    error: {
      code: 404,
      message: 'Requested entity was not found.',
      status: 'NOT_FOUND',
      details: [
        {
          '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
          errorCode: 'UNREGISTERED',
        },
      ],
    },
  },
};

/** `https.request` as the SDK calls it: records the body, answers `answer` as JSON. */
function fakeRequest(
  options: RequestOptions,
  onResponse: (response: IncomingMessage) => void,
): ClientRequest {
  const request = Object.assign(new EventEmitter(), {
    aborted: false,
    setTimeout: () => request,
    destroy: () => undefined,
    end: (entity?: Buffer | string) => {
      wire.push({
        host: options.host ?? options.hostname,
        path: options.path,
        body: JSON.parse(String(entity ?? '{}')) as Json,
      });
      setImmediate(() => {
        const response = Object.assign(new PassThrough(), {
          statusCode: answer.status,
          headers: { 'content-type': 'application/json; charset=UTF-8' },
        });
        onResponse(response as unknown as IncomingMessage);
        response.end(JSON.stringify(answer.body));
      });
    },
  });
  return request as unknown as ClientRequest;
}

describe(`firebase-admin ${PINNED_VERSION} on the messages we build (no network)`, () => {
  let app: App;
  const prune = jest.fn();
  /** Each person's stored devices: a browser registers with platform `web`. */
  let devices: { deviceTokens: string[]; deviceState: Json[] };

  const push = Object.create(PushNotificationService.prototype) as PushNotificationService;
  Object.assign(push, {
    preferencesModel: {
      findOne: () => ({
        select: () => ({
          exec: async () => {
            await Promise.resolve();
            return devices;
          },
        }),
      }),
      updateMany: async (...args: unknown[]) => {
        await Promise.resolve();
        prune(...args);
        return { modifiedCount: 1 };
      },
    },
    firebaseAdminService: { isInitialized: () => true },
    logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  });
  const built = push as unknown as {
    buildWebMessage(p: NotificationPayload, fid: string, o?: PushDispatchOptions): FidMessage;
    buildFirebaseMessage(p: NotificationPayload, t: string, o?: PushDispatchOptions): TokenMessage;
  };

  const userWith = (token: string, platform?: string): { userId: string } => {
    devices = {
      deviceTokens: [token],
      deviceState: platform ? [{ tokenHash: hashToken(token), platform }] : [],
    };
    return { userId: new Types.ObjectId().toHexString() };
  };

  beforeAll(() => {
    app = initializeApp({
      projectId: 'demo-test',
      credential: {
        getAccessToken: async () => {
          await Promise.resolve();
          return { access_token: 'test-access-token', expires_in: 3600 };
        },
      },
    });
  });

  afterAll(async () => {
    await deleteApp(app);
  });

  // Set before each case: the shared config restores every spy between cases
  // (`restoreMocks`), and a spy set once would let the second case reach FCM.
  beforeEach(() => {
    jest.spyOn(https, 'request').mockImplementation(fakeRequest as unknown as typeof https.request);
    wire = [];
    prune.mockClear();
    answer = { status: 200, body: { name: 'projects/demo-test/messages/m-1' } };
  });

  it(`runs against firebase-admin ${PINNED_VERSION}, whose internal paths it reads`, () => {
    const pkg = JSON.parse(
      readFileSync(join(MESSAGING_DIR, '..', '..', 'package.json'), 'utf-8'),
    ) as { version: string };
    expect(pkg.version).toBe(PINNED_VERSION);
  });

  describe("the SDK's own validation accepts every message the service builds", () => {
    it.each<[string, NotificationPayload, PushDispatchOptions]>([
      ['an untagged notice', PLAIN, {}],
      ['an urgent order, tagged by the payload', ORDER, {}],
      ['an engine send, tagged by the caller', PLAIN, { tag: 'send-1', channelId: 'offers' }],
      [
        'a notice with an image and a badge',
        { ...PLAIN, image: 'https://x.test/i.png', badge: 2 },
        {},
      ],
    ])('%s: the token message and the browser message', (_c, payload, options) => {
      const token = built.buildFirebaseMessage(payload, 'phone-1', options);
      const fid = built.buildWebMessage(payload, 'fid-1', options);

      expect(() => validateMessage(structuredClone(token))).not.toThrow();
      expect(() => validateMessage(structuredClone(fid))).not.toThrow();
    });

    // The validator is the real one, not a pass-through: it refuses what FCM would.
    it('refuses a message with two addresses', () => {
      expect(() =>
        validateMessage({ token: 'phone-1', fid: 'fid-1' } as unknown as Message),
      ).toThrow(/Exactly one of fid, topic, token or condition is required/);
    });
  });

  describe('a send through the real Messaging.send', () => {
    it("a phone's message reaches FCM v1 with its tag, and is accepted", async () => {
      const results = await push.dispatch(userWith('phone-1', 'android'), ORDER);

      expect(results).toEqual([
        {
          tokenHash: hashToken('phone-1'),
          result: 'accepted',
          fcmMessageId: 'projects/demo-test/messages/m-1',
        },
      ]);
      expect(wire).toHaveLength(1);
      expect(wire[0]).toMatchObject({
        host: 'fcm.googleapis.com',
        path: '/v1/projects/demo-test/messages:send',
      });
      expect(wire[0]?.body['message']).toMatchObject({
        token: 'phone-1',
        android: { notification: { tag: 'order-o1' } },
        apns: { headers: { 'apns-collapse-id': 'order-o1' } },
      });
      expect(wire[0]?.body['message']).not.toHaveProperty('webpush');
    });

    it("a browser's message reaches FCM v1 by its Installation ID, and is accepted", async () => {
      const results = await push.dispatch(userWith('fid-1', 'web'), ORDER);

      expect(results.map(result => result.result)).toEqual(['accepted']);
      expect(wire[0]?.body['message']).toMatchObject({
        fid: 'fid-1',
        webpush: {
          headers: { Urgency: 'high' },
          notification: { tag: 'order-o1', requireInteraction: true },
          fcmOptions: { link: LINK },
        },
      });
      expect(wire[0]?.body['message']).not.toHaveProperty('token');
    });

    it('a browser FCM answers UNREGISTERED is a dead Installation ID: invalid, and pruned', async () => {
      answer = UNREGISTERED;

      const results = await push.dispatch(userWith('fid-dead', 'web'), ORDER);

      expect(results).toEqual([
        expect.objectContaining({
          tokenHash: hashToken('fid-dead'),
          result: 'invalid',
          errorCode: 'messaging/installation-id-not-registered',
        }),
      ]);
      await new Promise(resolve => setImmediate(resolve));
      expect(prune).toHaveBeenCalledWith(
        { deviceTokens: { $in: ['fid-dead'] } },
        expect.anything(),
      );
    });

    it('a phone FCM answers UNREGISTERED is a dead token, by its own code', async () => {
      answer = UNREGISTERED;

      const results = await push.dispatch(userWith('phone-dead', 'android'), ORDER);

      expect(results).toEqual([
        expect.objectContaining({
          result: 'invalid',
          errorCode: 'messaging/registration-token-not-registered',
        }),
      ]);
    });

    it("classifyFcmError reads the SDK's own error for a dead browser as invalid", async () => {
      answer = UNREGISTERED;
      const { getMessaging } = await import('firebase-admin/messaging');

      const error: unknown = await getMessaging()
        .send(built.buildWebMessage(ORDER, 'fid-dead'))
        .then(
          () => undefined,
          (reason: unknown) => reason,
        );

      expect(error).toMatchObject({ code: 'messaging/installation-id-not-registered' });
      expect(classifyFcmError(error)).toBe('invalid');
    });
  });
});
