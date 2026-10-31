/**
 * The phone's notification permission, mapped once for the two readers: the
 * sheet and Settings (`access`) and the device registration (`osPermission`).
 *
 * The phone is `fakeNotificationPhone`, which answers only what
 * react-native-permissions 5.6.2 answers: on Android a check never says
 * `blocked`, so "refused for good" is known only from the last request.
 */

jest.mock(
  'react-native-permissions',
  () => jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule,
);

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import { RESULTS, checkNotifications, requestNotifications } from 'react-native-permissions';

import { mmkvStorage } from '@/storage/mmkv';
import { givenPhone, type PhoneOptions } from '@/test-utils/fakeNotificationPhone';

import {
  PERMISSION_REQUEST_RECORD_KEY,
  accessFromCheck,
  askNotificationPermission,
  readNotificationPermission,
} from '../notificationPermission';

import type { PermissionStatus } from 'react-native-permissions';

const mockCheck = checkNotifications as jest.Mock;
const mockRequest = requestNotifications as jest.Mock;

const ALLOWED = { access: 'allowed', osPermission: 'granted' };
const ASKABLE = { access: 'askable', osPermission: 'denied' };
const BLOCKED = { access: 'blocked', osPermission: 'denied' };
const UNSUPPORTED = { access: 'unsupported', osPermission: 'unknown' };

beforeEach(() => {
  jest.clearAllMocks();
  mmkvStorage.remove(PERMISSION_REQUEST_RECORD_KEY);
});

describe('readNotificationPermission', () => {
  it.each<[string, PhoneOptions, object]>([
    ['Android 14, granted', { state: 'granted' }, ALLOWED],
    ['Android 14, never asked', { state: 'notAsked' }, ASKABLE],
    ['Android 14, refused once', { state: 'refusedOnce' }, ASKABLE],
    [
      'Android 14, no permission (unavailable)',
      { state: 'notAsked', unsupported: true },
      UNSUPPORTED,
    ],
    ['Android 12, notifications on', { api: 31, state: 'granted' }, ALLOWED],
    ['Android 12, notifications off', { api: 31, state: 'refusedForGood' }, BLOCKED],
    ['iOS, not decided', { os: 'ios', state: 'notAsked' }, ASKABLE],
    ['iOS, refused', { os: 'ios', state: 'refusedForGood' }, BLOCKED],
  ])('%s', async (_label, phone, expected) => {
    givenPhone(phone);
    await expect(readNotificationPermission()).resolves.toEqual(expected);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('Android 14 refused for good reads askable until a request has said so (the check cannot)', async () => {
    givenPhone({ state: 'refusedForGood' });
    await expect(readNotificationPermission()).resolves.toEqual(ASKABLE);

    await expect(askNotificationPermission()).resolves.toBe('blocked');
    await expect(readNotificationPermission()).resolves.toEqual(BLOCKED);
  });

  it('a phone turned back on in its settings forgets the recorded refusal', async () => {
    const phone = givenPhone({ state: 'refusedForGood' });
    await askNotificationPermission();
    phone.state = 'granted';
    await expect(readNotificationPermission()).resolves.toEqual(ALLOWED);

    // Turned off again in the settings: Android can show its dialog again.
    phone.state = 'refusedOnce';
    await expect(readNotificationPermission()).resolves.toEqual(ASKABLE);
  });

  it('returns null when the native read fails', async () => {
    givenPhone({ state: 'granted' });
    mockCheck.mockRejectedValueOnce(new Error('no activity'));
    await expect(readNotificationPermission()).resolves.toBeNull();
  });
});

describe('accessFromCheck', () => {
  it('maps every status the library can return, on Android 14', () => {
    givenPhone({ state: 'notAsked' });
    const mapped = Object.fromEntries(
      Object.values(RESULTS).map(s => [s, accessFromCheck(s as PermissionStatus)]),
    );
    expect(mapped).toEqual({
      granted: 'allowed',
      limited: 'allowed',
      denied: 'askable',
      blocked: 'blocked',
      unavailable: 'unsupported',
    });
  });

  it('reads a status it does not know as "cannot tell", not as allowed', () => {
    givenPhone({ state: 'notAsked' });
    expect(accessFromCheck('provisional' as PermissionStatus)).toBe('unsupported');
  });
});

describe('askNotificationPermission', () => {
  it.each<[string, PhoneOptions, string, number]>([
    ['Android 14, first dialog, Allow', { state: 'notAsked', answer: 'allow' }, 'allowed', 1],
    ["Android 14, first dialog, Don't allow", { state: 'notAsked', answer: 'deny' }, 'refused', 1],
    ['Android 14, repeat dialog, Allow', { state: 'refusedOnce', answer: 'allow' }, 'allowed', 1],
    [
      "Android 14, repeat dialog, Don't allow",
      { state: 'refusedOnce', answer: 'deny' },
      'refused',
      1,
    ],
    ['Android 14, refused for good: no dialog', { state: 'refusedForGood' }, 'blocked', 0],
    ['Android 14, unavailable', { state: 'notAsked', unsupported: true }, 'unsupported', 0],
    [
      'Android 12, notifications off: no dialog',
      { api: 31, state: 'refusedForGood' },
      'blocked',
      0,
    ],
    ["iOS, dialog, Don't allow", { os: 'ios', state: 'notAsked', answer: 'deny' }, 'refused', 1],
    ['iOS, dialog, Allow', { os: 'ios', state: 'notAsked', answer: 'allow' }, 'allowed', 1],
  ])('%s', async (_label, options, outcome, dialogs) => {
    const phone = givenPhone(options);
    await expect(askNotificationPermission()).resolves.toBe(outcome);
    expect(phone.dialogs).toBe(dialogs);
  });

  it('a refusal in the repeat dialog is remembered: the next read is blocked, not askable', async () => {
    givenPhone({ state: 'refusedOnce', answer: 'deny' });
    await askNotificationPermission();
    await expect(readNotificationPermission()).resolves.toEqual(BLOCKED);
  });

  it('a request below Android 13 records nothing: after an upgrade to 13+, Android can ask', async () => {
    givenPhone({ api: 31, state: 'refusedForGood' });
    await expect(askNotificationPermission()).resolves.toBe('blocked');

    // The same phone on Android 14: the off setting became a denied permission.
    givenPhone({ api: 34, state: 'refusedOnce' });
    await expect(readNotificationPermission()).resolves.toEqual(ASKABLE);
  });

  it('a first refusal is not: Android can still ask', async () => {
    givenPhone({ state: 'notAsked', answer: 'deny' });
    await askNotificationPermission();
    await expect(readNotificationPermission()).resolves.toEqual(ASKABLE);
  });

  it('returns null when the request fails, and records nothing', async () => {
    givenPhone({ state: 'refusedOnce' });
    mockRequest.mockRejectedValueOnce(new Error('activity not attached'));
    await expect(askNotificationPermission()).resolves.toBeNull();
    await expect(readNotificationPermission()).resolves.toEqual(ASKABLE);
  });
});
