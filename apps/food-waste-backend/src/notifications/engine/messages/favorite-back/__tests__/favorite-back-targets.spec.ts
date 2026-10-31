/**
 * `targetsOf` on stored shapes the device-token route never writes (old or
 * hand-edited rows): a malformed device state is ignored, a hash recorded
 * twice keeps an OS refusal over a channel state, and a retry is judged on
 * its own devices (all excluded: `denied` / `channel_off`; all gone from the
 * list: nothing to try). The shapes the route does write are
 * covered over HTTP in `offers-channel-eligibility.integration.spec.ts`.
 */
import { OFFERS_CHANNEL_REPORT_INTERVAL_MS } from '@foodwaste/shared';

import { hashToken } from '../../../../utils/push-device-result.util';
import {
  OFFERS_CHANNEL_STATE_MAX_AGE_MS,
  type PushPreferences,
  targetsOf,
} from '../favorite-back-recipient.check';

const NOW = new Date('2026-10-29T11:00:00.000Z');
const A = hashToken('tok-a');
const B = hashToken('tok-b');
const channelOff = (tokenHash: string, checkedAt: unknown = NOW) => ({
  tokenHash,
  osPermission: 'granted',
  offersChannel: 'disabled',
  offersChannelCheckedAt: checkedAt,
});
const prefsWith = (deviceState: unknown, tokens: unknown = ['tok-a']): PushPreferences => ({
  deviceTokens: tokens,
  deviceState,
});

describe('targetsOf', () => {
  it('a token that is not text, or empty, is no device', () => {
    expect(targetsOf(prefsWith([], [42, '', null, 'tok-a']), NOW)).toEqual({
      kind: 'ok',
      send: new Set([A]),
    });
  });

  it('only the latest NOTIFICATION_DEVICE_TOKENS_MAX devices, once each, as dispatch selects them', () => {
    const tokens = ['tok-a', ...Array.from({ length: 10 }, (_, i) => `tok-${i}`), 'tok-9'];
    expect(targetsOf(prefsWith([], tokens), NOW)).toEqual({
      kind: 'ok',
      send: new Set(Array.from({ length: 10 }, (_, i) => hashToken(`tok-${i}`))),
    });
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'denied'],
    ['a number', 7],
    ['no token hash', { osPermission: 'denied' }],
    ['a token hash that is not text', { tokenHash: 42, osPermission: 'denied' }],
  ])('a device state that is %s is ignored: the device stays in', (_label, state) => {
    expect(targetsOf(prefsWith([state]), NOW)).toEqual({ kind: 'ok', send: new Set([A]) });
  });

  it.each<[string, unknown]>([
    ['missing', undefined],
    ['an object', { 0: channelOff(A) }],
    ['a string', 'disabled'],
  ])('device states that are %s exclude nobody', (_label, deviceState) => {
    expect(targetsOf(prefsWith(deviceState), NOW)).toEqual({ kind: 'ok', send: new Set([A]) });
  });

  it.each<[string, unknown]>([
    ['a string', NOW.toISOString()],
    ['a number', NOW.getTime()],
    ['an invalid date', new Date('not a date')],
    ['null', null],
  ])('a disabled channel whose check time is %s does not exclude', (_label, checkedAt) => {
    expect(targetsOf(prefsWith([channelOff(A, checkedAt)]), NOW)).toEqual({
      kind: 'ok',
      send: new Set([A]),
    });
  });

  it('a disabled channel with no check time does not exclude', () => {
    const { offersChannelCheckedAt: _dropped, ...entry } = channelOff(A);
    expect(targetsOf(prefsWith([entry]), NOW).kind).toBe('ok');
  });

  it('a disabled channel checked after `now` (a clock ahead) is recent', () => {
    const ahead = new Date(NOW.getTime() + 60_000);
    expect(targetsOf(prefsWith([channelOff(A, ahead)]), NOW)).toEqual({ kind: 'channel_off' });
  });

  it.each<[string, number, string]>([
    ['exactly the max age', OFFERS_CHANNEL_STATE_MAX_AGE_MS, 'channel_off'],
    ['one ms past it', OFFERS_CHANNEL_STATE_MAX_AGE_MS + 1, 'ok'],
  ])('a disabled channel checked %s ago', (_label, age, kind) => {
    const checkedAt = new Date(NOW.getTime() - age);
    expect(targetsOf(prefsWith([channelOff(A, checkedAt)]), NOW).kind).toBe(kind);
  });

  it.each([['enabled'], ['unknown'], ['unsupported']])('a %s channel does not exclude', state => {
    const entry = { ...channelOff(A), offersChannel: state };
    expect(targetsOf(prefsWith([entry]), NOW).kind).toBe('ok');
  });

  it.each<[string, unknown[]]>([
    ['the refusal first', [{ tokenHash: A, osPermission: 'denied' }, channelOff(A)]],
    ['the channel first', [channelOff(A), { tokenHash: A, osPermission: 'denied' }]],
  ])(
    'a hash recorded twice, refused by its OS and with its channel off, is denied (%s)',
    (_label, states) => {
      expect(targetsOf(prefsWith(states), NOW)).toEqual({ kind: 'denied' });
    },
  );

  it('one device refused by its OS, one with its channel off: channel_off', () => {
    const states = [{ tokenHash: A, osPermission: 'denied' }, channelOff(B)];
    expect(targetsOf(prefsWith(states, ['tok-a', 'tok-b']), NOW)).toEqual({ kind: 'channel_off' });
  });

  describe('a retry is judged on the devices it would go to, not on the others', () => {
    const C = hashToken('tok-c');
    const tokens = ['tok-a', 'tok-b', 'tok-c'];

    it.each<[string, unknown[], string[], string]>([
      ['its one device has its channel off', [channelOff(A)], [A], 'channel_off'],
      [
        'its one device is refused by its OS',
        [{ tokenHash: A, osPermission: 'denied' }],
        [A],
        'denied',
      ],
      [
        'one refused by its OS, one with its channel off',
        [{ tokenHash: A, osPermission: 'denied' }, channelOff(B)],
        [A, B],
        'channel_off',
      ],
      [
        'both refused by their OS',
        [
          { tokenHash: A, osPermission: 'denied' },
          { tokenHash: B, osPermission: 'denied' },
        ],
        [A, B],
        'denied',
      ],
    ])('%s, another device allowed: never `none`', (_label, states, retrying, kind) => {
      expect(targetsOf(prefsWith(states, tokens), NOW, retrying)).toEqual({ kind });
    });

    it('a device excluded outside the retry does not count', () => {
      const states = [{ tokenHash: B, osPermission: 'denied' }, channelOff(C)];
      expect(targetsOf(prefsWith(states, tokens), NOW, [A])).toEqual({
        kind: 'ok',
        send: new Set([A]),
      });
    });

    it.each<[string, string[]]>([
      ['none of its devices is in the list any more', [hashToken('tok-gone')]],
      ['it names no device', []],
    ])('%s: nothing to try, even with others allowed', (_label, retrying) => {
      expect(targetsOf(prefsWith([channelOff(A)], tokens), NOW, retrying)).toEqual({
        kind: 'none',
      });
    });
  });

  it("the channel state outlives a week without the app's daily report", () => {
    // The app reports at least every OFFERS_CHANNEL_REPORT_INTERVAL_MS while used:
    // a `disabled` must not lapse while the phone is still in normal use.
    expect(OFFERS_CHANNEL_STATE_MAX_AGE_MS).toBeGreaterThanOrEqual(
      7 * OFFERS_CHANNEL_REPORT_INTERVAL_MS,
    );
  });

  it('a retry goes only to the devices still in that answered "not now"', () => {
    const states = [channelOff(A)];
    expect(targetsOf(prefsWith(states, ['tok-a', 'tok-b']), NOW, [A, B])).toEqual({
      kind: 'ok',
      send: new Set([B]),
    });
  });
});
