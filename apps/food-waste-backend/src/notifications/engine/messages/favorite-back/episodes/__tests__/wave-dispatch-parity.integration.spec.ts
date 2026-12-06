/**
 * Planning and dispatch agree on who can receive a favourite-back push (fix
 * wave X1): one table drives both. For each person, the wave plans them
 * exactly when a send planned for them would end `sent`; everyone else is
 * left out of the wave, so its places go to people who can receive it, and
 * the dispatch of a send planned for them anyway ends with the table's reason.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/notifications/engine/messages/favorite-back/episodes/__tests__/wave-dispatch-parity
 */
import { OrderStatus, UserRole, UserStatus } from '@foodwaste/shared';
import { Types } from 'mongoose';

import {
  type EngineHarness,
  engineHarness,
  oid,
  type SendableOptions,
} from '../../../../../../../test/helpers/notification-engine-harness';
import { tunisDayOf } from '../../../../ledger/send-ledger';
import { DEFAULT_ENGINE_SETTINGS } from '../../../../settings/engine-settings';

import type { TokenMessage } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mockFcmSend }) }));

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 12:00 in Tunis. */
const NOON = new Date('2026-10-29T11:00:00.000Z');
const plus = (base: Date, ms: number) => new Date(base.getTime() + ms);

type Json = Record<string, unknown>;
type Offer = { offerId: string; ownerId: string };
type Saver = Omit<SendableOptions, 'offer' | 'shop'>;
/** What the dispatch of a send planned for this person ends as. */
type Expected = { status: 'sent' } | { status: 'skipped' | 'failed'; reason: string };

const sent: Expected = { status: 'sent' };
const skipped = (reason: string): Expected => ({ status: 'skipped', reason });
const failed = (reason: string): Expected => ({ status: 'failed', reason });
/** The daily cap's places, all taken on `day` by other sends. */
const capFull = (day: Date): Json => ({
  promotionalDay: tunisDayOf(day),
  promotionalSends: Array.from(
    { length: DEFAULT_ENGINE_SETTINGS.maxPromotionalPerDay },
    () => new Types.ObjectId(),
  ),
});

describe('wave planning and dispatch agree (real MongoDB)', () => {
  let h: EngineHarness;

  beforeAll(async () => {
    h = await engineHarness(`wave_parity_${Date.now()}`);
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.reset();
    mockFcmSend.mockReset();
    mockFcmSend.mockResolvedValue('msg');
  });

  const saver =
    (options: Saver): ((o: Offer) => Promise<string>) =>
    async o => {
      const userId = await h.saver(o.offerId, NOON, options);
      return userId;
    };
  const withOrder =
    (status: OrderStatus): ((o: Offer) => Promise<string>) =>
    async o => {
      const userId = await h.saver(o.offerId, NOON);
      await h.col('orders').insertOne({
        customerId: oid(userId),
        status,
        items: [{ offerId: oid(o.offerId), quantity: 1 }],
        createdAt: plus(NOON, -MINUTE),
      });
      return userId;
    };

  it.each<[string, (o: Offer) => Promise<string>, Expected]>([
    ['someone who can receive it', saver({}), sent],
    [
      'consent revoked',
      saver({ preference: { consents: { favoriteBack: { status: 'revoked' } } } }),
      skipped('no_consent'),
    ],
    ['no preference document', saver({ preference: null }), skipped('no_consent')],
    [
      'the master push switch off',
      saver({ preference: { globalPushEnabled: false } }),
      skipped('push_disabled'),
    ],
    [
      'the master push switch unset',
      saver({ preference: { globalPushEnabled: undefined } }),
      skipped('push_disabled'),
    ],
    [
      'the offers channel off',
      saver({ preference: { channels: { offers: { push: false, email: false, sms: false } } } }),
      skipped('category_off'),
    ],
    ['no device', saver({ tokens: [] }), failed('no_device')],
    [
      'every device refused by its OS',
      saver({ tokens: ['tok-a', 'tok-b'], denied: ['tok-a', 'tok-b'] }),
      skipped('os_denied'),
    ],
    [
      'one device of two refused by its OS',
      saver({ tokens: ['tok-a', 'tok-b'], denied: ['tok-a'] }),
      sent,
    ],
    ['an open order on the offer', withOrder(OrderStatus.CONFIRMED), skipped('open_order')],
    ['a cancelled order on the offer', withOrder(OrderStatus.CANCELLED), sent],
    ["today's cap already reached", saver({ preference: capFull(NOON) }), skipped('cap_reached')],
    ["yesterday's cap reached", saver({ preference: capFull(plus(NOON, -DAY)) }), sent],
    [
      'a suspended account',
      saver({ user: { status: UserStatus.SUSPENDED } }),
      skipped('user_ineligible'),
    ],
    ['a merchant', saver({ user: { role: UserRole.MERCHANT } }), skipped('user_ineligible')],
    ['a removed favourite', saver({ favourite: { isActive: false } }), skipped('not_favourite')],
    [
      'this offer muted (its favourite kept, its pushes off)',
      saver({ favourite: { preferences: { pushNotifications: false } } }),
      skipped('offer_muted'),
    ],
    [
      'a muted favourite since removed',
      saver({ favourite: { isActive: false, preferences: { pushNotifications: false } } }),
      skipped('not_favourite'),
    ],
    [
      'a favourite saved before the per-offer switch existed',
      saver({ favourite: { preferences: {} } }),
      sent,
    ],
    [
      'the shop owner',
      async o => {
        const owner = await h.saver(o.offerId, NOON, { userId: o.ownerId });
        return owner;
      },
      skipped('owner'),
    ],
  ])('%s: planned exactly when the dispatch would send', async (_label, setup, expected) => {
    const s = await h.sendable(NOON, { favourite: null, preference: null });
    const person = await setup(s);
    const episodeId = new Types.ObjectId();
    await h.col('offer_comebacks').insertOne({
      _id: episodeId,
      offerId: oid(s.offerId),
      seq: 1,
      reason: 'stock',
      comebackAt: plus(NOON, -2 * MINUTE),
      status: 'open',
      wave: 0,
      nextWaveAt: NOON,
    });

    await h.waves.runDue(NOON);

    const row = await h.col('notification_sends').findOne({ episodeId, userId: oid(person) });
    expect(row !== null).toBe(expected.status === 'sent');

    // The same person, planned anyway: what dispatch decides.
    let sendId = row?._id.toHexString();
    if (sendId === undefined) {
      const plan = await h.engine.plan(
        { type: 'favorite_back', userId: person, offerId: s.offerId, dueAt: NOON },
        NOON,
      );
      if (!plan.planned) {
        throw new Error(`The send key refused a plan: ${plan.reason}`);
      }
      sendId = plan.sendId;
    }
    await expect(h.engine.process(sendId, NOON)).resolves.toEqual(expected);
  });
});
