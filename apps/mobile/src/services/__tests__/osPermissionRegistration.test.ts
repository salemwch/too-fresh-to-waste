/**
 * The device registration carries the phone's notification permission
 * (`osPermission`), and every later report goes through one serialized
 * reporter: one write at a time, each reading the permission at its turn, an
 * equal value skipped, nothing while signed out, and the sign-out's DELETE
 * after any write in flight. The seam is the HTTP call (axios): the real
 * service, permission mapping and bookkeeping run; the phone is
 * `fakeNotificationPhone` (only what react-native-permissions 5.6.2 answers,
 * and what the app's NotificationChannels module answers, behind the real
 * JS wrapper).
 */

jest.mock(
  'react-native-permissions',
  () => jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule,
);

jest.mock('@/native/NotificationChannels', () =>
  jest.requireActual('@/test-utils/fakeNotificationPhone').channelsWrapper(),
);

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

const mockDeleteToken = jest.fn<Promise<void>, unknown[]>(() => Promise.resolve());
const mockOnTokenRefresh = jest.fn((_m: unknown, _cb: (token: string) => void) => jest.fn());
jest.mock('@react-native-firebase/messaging', () => ({
  getMessaging: jest.fn(),
  getToken: jest.fn(() => Promise.resolve('fcm-token')),
  onMessage: jest.fn(() => jest.fn()),
  onNotificationOpenedApp: jest.fn(() => jest.fn()),
  getInitialNotification: jest.fn(),
  isDeviceRegisteredForRemoteMessages: jest.fn(() => true),
  registerDeviceForRemoteMessages: jest.fn(),
  onTokenRefresh: (m: unknown, cb: (token: string) => void) => mockOnTokenRefresh(m, cb),
  deleteToken: (...a: unknown[]) => mockDeleteToken(...a),
}));

jest.mock('@/features/notifications/services/notificationTap', () => ({
  openFromNotification: jest.fn(),
}));

const mockAccessToken = jest.fn<Promise<string | null>, []>(() => Promise.resolve('jwt'));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: { getAccessToken: () => mockAccessToken() },
}));

const mockPost = jest.fn();
const mockDelete = jest.fn();
jest.mock('axios', () => ({
  __esModule: true,
  default: {
    post: (...a: unknown[]) => mockPost(...a),
    delete: (...a: unknown[]) => mockDelete(...a),
  },
}));

import { getToken } from '@react-native-firebase/messaging';
import { checkNotifications } from 'react-native-permissions';

import { OFFERS_CHANNEL_REPORT_INTERVAL_MS } from '@foodwaste/shared';

import {
  clearDeviceRegistered,
  isDeviceRegistered,
  markDeviceRegistered,
} from '@/features/notifications/services/deviceRegistrationMarker';
import { PERMISSION_REQUEST_RECORD_KEY } from '@/features/notifications/services/notificationPermission';
import { mmkvStorage } from '@/storage/mmkv';
import {
  channelsModule,
  givenPhone,
  type FakePhone,
  type PhoneOptions,
} from '@/test-utils/fakeNotificationPhone';

import {
  DEVICE_CALL_TIMEOUT_MS,
  notificationService as service,
  SIGN_OUT_START_TIMEOUT_MS,
} from '../NotificationService';

const mockCheck = checkNotifications as jest.Mock;
const mockGetToken = getToken as jest.MockedFunction<typeof getToken>;

/** A POST the test answers by hand. */
function heldPost(): () => void {
  let release!: () => void;
  mockPost.mockImplementationOnce(
    () => new Promise(resolve => (release = () => resolve({ data: {} }))),
  );
  return () => release();
}

/** Lets queued promise chains run. */
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

let phone: FakePhone;

beforeEach(async () => {
  jest.clearAllMocks();
  mmkvStorage.remove(PERMISSION_REQUEST_RECORD_KEY);
  mockAccessToken.mockResolvedValue('jwt');
  mockPost.mockResolvedValue({ data: {} });
  mockDelete.mockResolvedValue({ data: {} });
  mockGetToken.mockResolvedValue('fcm-token');
  phone = givenPhone({ state: 'granted' });
  // Each test starts signed out, as a fresh launch does, on a phone never registered.
  await signOut(null);
  clearDeviceRegistered();
  jest.clearAllMocks();
});

/** A sign-out path hands over the token it holds and, here, has already cleared the session. */
const signOut = (accessToken: string | null = 'jwt', ready: Promise<void> = Promise.resolve()) =>
  service.signOutDevice(accessToken, ready);

const sentTokens = () =>
  mockPost.mock.calls.map(call => (call[1] as { deviceToken: string }).deviceToken);

const sentPermissions = () =>
  mockPost.mock.calls.map(call => (call[1] as Record<string, unknown>)['osPermission']);

const sentChannels = () =>
  mockPost.mock.calls.map(call => (call[1] as Record<string, unknown>)['offersChannel']);

const mockGetChannelState = channelsModule.getChannelState as jest.Mock;

describe('registerTokenWithBackend', () => {
  it('sends the value it is given', async () => {
    await expect(service.registerTokenWithBackend('tok', 'denied')).resolves.toBe(true);
    expect(mockPost.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ deviceToken: 'tok', osPermission: 'denied' }),
    );
    expect(mockCheck).not.toHaveBeenCalled();
  });

  it.each([
    ['Android 14 granted', { state: 'granted' }, 'granted'],
    ['Android 14 never asked', { state: 'notAsked' }, 'denied'],
    ['Android 12 notifications off', { api: 31, state: 'refusedForGood' }, 'denied'],
    ['no notification permission', { state: 'notAsked', unsupported: true }, 'unknown'],
  ] as const)('reads the permission when not given: %s -> %s', async (_l, options, sent) => {
    givenPhone(options);
    await service.registerTokenWithBackend('tok');
    expect(sentPermissions()).toEqual([sent]);
  });

  it('sends no osPermission rather than a guess when the read fails', async () => {
    mockCheck.mockRejectedValueOnce(new Error('native'));
    await service.registerTokenWithBackend('tok');
    expect(mockPost.mock.calls[0]?.[1]).not.toHaveProperty('osPermission');
  });

  it('reports false and sends nothing without an access token', async () => {
    mockAccessToken.mockResolvedValue(null);
    await expect(service.registerTokenWithBackend('tok', 'granted')).resolves.toBe(false);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('reports false when the server refuses it', async () => {
    mockPost.mockRejectedValueOnce(new Error('500'));
    await expect(service.registerTokenWithBackend('tok', 'granted')).resolves.toBe(false);
  });
});

describe('reportOsPermissionIfChanged', () => {
  it('sends nothing when the permission is what the sign-in registration sent', async () => {
    await service.registerDevice();
    mockPost.mockClear();
    await service.reportOsPermissionIfChanged();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('re-registers once when it changed, then not again for the same value', async () => {
    await service.registerDevice();
    mockPost.mockClear();
    phone.state = 'refusedOnce';

    await service.reportOsPermissionIfChanged();
    await service.reportOsPermissionIfChanged();
    expect(sentPermissions()).toEqual(['denied']);
  });

  it('retries a change the server did not take', async () => {
    await service.registerDevice();
    phone.state = 'refusedOnce';
    mockPost.mockClear();
    mockPost.mockRejectedValueOnce(new Error('offline'));
    await service.reportOsPermissionIfChanged();
    await service.reportOsPermissionIfChanged();
    expect(sentPermissions()).toEqual(['denied', 'denied']);
  });

  it('sends nothing when the permission cannot be read, or without an FCM token', async () => {
    await service.registerDevice();
    phone.state = 'refusedOnce';
    mockPost.mockClear();
    mockCheck.mockRejectedValueOnce(new Error('native'));
    await service.reportOsPermissionIfChanged();
    mockGetToken.mockRejectedValueOnce(new Error('no play services'));
    await service.reportOsPermissionIfChanged();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('sends nothing while signed out', async () => {
    phone.state = 'refusedOnce';
    await service.reportOsPermissionIfChanged();
    expect(mockPost).not.toHaveBeenCalled();
  });
});

describe('the Offers channel (Android only)', () => {
  describe('the sign-in registration sends what the phone does with it', () => {
    it.each([
      ['Android 7.1 (API 25, no channels)', { api: 25, state: 'granted' }, 'unsupported'],
      ['the channel as the app made it', { state: 'granted' }, 'enabled'],
      ['importance HIGH', { state: 'granted', offersChannel: { importance: 'high' } }, 'enabled'],
      [
        'importance LOW (still shown, quietly)',
        { state: 'granted', offersChannel: { importance: 'low' } },
        'enabled',
      ],
      [
        'importance MIN (still shown, quietly)',
        { state: 'granted', offersChannel: { importance: 'min' } },
        'enabled',
      ],
      [
        'the channel turned off',
        { state: 'granted', offersChannel: { importance: 'none' } },
        'disabled',
      ],
      [
        'its group blocked (API 28+)',
        { api: 28, state: 'granted', offersChannel: { importance: 'default', groupBlocked: true } },
        'disabled',
      ],
      [
        'a blocked group below API 28 (no group blocking there)',
        { api: 27, state: 'granted', offersChannel: { importance: 'default', groupBlocked: true } },
        'enabled',
      ],
      ['the channel missing', { state: 'granted', offersChannel: 'missing' }, 'unknown'],
      // The channel's own state: the app-wide block is osPermission's to say.
      [
        'notifications off for the whole app, the channel as the app made it (Android 12)',
        { api: 31, state: 'refusedForGood' },
        'enabled',
      ],
      [
        'notifications off for the whole app and the channel turned off (Android 12)',
        { api: 31, state: 'refusedForGood', offersChannel: { importance: 'none' } },
        'disabled',
      ],
    ] as [string, PhoneOptions, string][])('%s -> %s', async (_l, options, sent) => {
      givenPhone(options);
      await service.registerDevice();
      expect(sentChannels()).toEqual([sent]);
    });

    it("Android 13+ never asked: still registered, permission denied, the channel's own state", async () => {
      givenPhone({ state: 'notAsked' });
      await service.registerDevice();
      expect(mockPost.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({ osPermission: 'denied', offersChannel: 'enabled' }),
      );
    });

    it('an app-wide block with the permission unreadable never reads as the channel being off', async () => {
      // The server keeps its earlier osPermission (say granted): a channel
      // `disabled` here would turn an app-wide block into channel_off.
      givenPhone({ api: 31, state: 'refusedForGood' });
      mockCheck.mockRejectedValueOnce(new Error('native'));
      await service.registerTokenWithBackend('tok');
      expect(mockPost.mock.calls[0]?.[1]).not.toHaveProperty('osPermission');
      expect(sentChannels()).toEqual(['enabled']);
    });

    it('iOS sends no offersChannel and asks no channel module', async () => {
      givenPhone({ os: 'ios', state: 'granted' });
      await service.registerDevice();
      expect(mockPost.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({ platform: 'ios', osPermission: 'granted' }),
      );
      expect(mockPost.mock.calls[0]?.[1]).not.toHaveProperty('offersChannel');
      expect(mockGetChannelState).not.toHaveBeenCalled();
    });

    it('a channel that cannot be read is left out, never guessed', async () => {
      mockGetChannelState.mockRejectedValueOnce(new Error('native'));
      await service.registerDevice();
      expect(mockPost.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({ osPermission: 'granted' }),
      );
      expect(mockPost.mock.calls[0]?.[1]).not.toHaveProperty('offersChannel');
    });
  });

  describe('reports', () => {
    let now: number;
    let clock: jest.SpyInstance<number, []>;
    beforeEach(() => {
      now = 1_800_000_000_000;
      clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    });
    afterEach(() => clock.mockRestore());

    it('turned off in the phone settings, then back on: one report each', async () => {
      await service.registerDevice();
      mockPost.mockClear();

      phone.offersChannel = { importance: 'none' };
      await service.reportOsPermissionIfChanged();
      await service.reportOsPermissionIfChanged();
      phone.offersChannel = { importance: 'default' };
      await service.reportOsPermissionIfChanged();

      expect(sentChannels()).toEqual(['disabled', 'enabled']);
      expect(sentPermissions()).toEqual(['granted', 'granted']);
    });

    it('unchanged and recent: nothing is sent', async () => {
      await service.registerDevice();
      mockPost.mockClear();
      now += OFFERS_CHANNEL_REPORT_INTERVAL_MS - 1;
      await service.reportOsPermissionIfChanged();
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('unchanged for a day: sent again once, then not until the next day', async () => {
      phone.offersChannel = { importance: 'none' };
      await service.registerDevice();
      mockPost.mockClear();

      now += OFFERS_CHANNEL_REPORT_INTERVAL_MS;
      await service.reportOsPermissionIfChanged();
      await service.reportOsPermissionIfChanged();
      expect(sentChannels()).toEqual(['disabled']);
    });

    it('the day counts from the last report the server took, not from a refused one', async () => {
      await service.registerDevice();
      mockPost.mockClear();
      now += OFFERS_CHANNEL_REPORT_INTERVAL_MS;
      mockPost.mockRejectedValueOnce(new Error('offline'));
      await service.reportOsPermissionIfChanged();
      await service.reportOsPermissionIfChanged();
      expect(sentChannels()).toEqual(['enabled', 'enabled']);
    });

    it('a channel that cannot be read is no change: nothing is sent', async () => {
      await service.registerDevice();
      mockPost.mockClear();
      phone.offersChannel = { importance: 'none' };
      mockGetChannelState.mockRejectedValueOnce(new Error('native'));
      await service.reportOsPermissionIfChanged();
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('a registration that could not read the channel keeps what the server last took', async () => {
      await service.registerDevice(); // enabled
      await service.registerTokenWithBackend('fcm-token', 'granted', null); // e.g. a token refresh
      mockPost.mockClear();
      await service.reportOsPermissionIfChanged();
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('a permission change with the channel unreadable sends the permission alone', async () => {
      await service.registerDevice();
      mockPost.mockClear();
      phone.state = 'refusedOnce';
      mockGetChannelState.mockRejectedValueOnce(new Error('native'));
      await service.reportOsPermissionIfChanged();
      expect(sentPermissions()).toEqual(['denied']);
      expect(mockPost.mock.calls[0]?.[1]).not.toHaveProperty('offersChannel');
    });

    it("Android 13+ permission withdrawn: reported denied, with the channel's own state", async () => {
      await service.registerDevice();
      mockPost.mockClear();
      phone.state = 'refusedOnce';
      await service.reportOsPermissionIfChanged();
      expect(mockPost.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({ osPermission: 'denied', offersChannel: 'enabled' }),
      );
    });

    it('iOS: no daily report and never an offersChannel', async () => {
      givenPhone({ os: 'ios', state: 'granted' });
      await service.registerDevice();
      mockPost.mockClear();
      now += OFFERS_CHANNEL_REPORT_INTERVAL_MS * 2;
      await service.reportOsPermissionIfChanged();
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('sign-out forgets it: the next account reports even the same state', async () => {
      await service.registerDevice(); // account A: enabled
      await signOut();
      mockPost.mockClear();

      // Account B's registration cannot read the channel.
      mockGetChannelState.mockRejectedValueOnce(new Error('native'));
      await service.registerDevice();
      await service.reportOsPermissionIfChanged();
      expect(sentChannels()).toEqual([undefined, 'enabled']);
    });

    it('a channel report landing after a sign-out does not count for the next account', async () => {
      await service.registerDevice();
      mockPost.mockClear();
      phone.offersChannel = { importance: 'none' };
      const release = heldPost();
      void service.reportOsPermissionIfChanged(); // in flight: disabled
      await flush();
      const signedOut = signOut();
      release();
      await signedOut;

      mockPost.mockClear();
      mockGetChannelState.mockRejectedValueOnce(new Error('native'));
      await service.registerDevice();
      await service.reportOsPermissionIfChanged();
      expect(sentChannels()).toEqual([undefined, 'disabled']);
    });
  });
});

describe('one write at a time, the newest read last', () => {
  it('a report asked while the sign-in registration is in flight waits, and sends the newer value after it', async () => {
    // The sign-in dialog is up: the registration reads "denied".
    phone.state = 'notAsked';
    const releaseRegister = heldPost();
    const registered = service.registerDevice();
    await flush();
    expect(sentPermissions()).toEqual(['denied']);

    // The user taps Allow; the answer is reported before the registration lands.
    phone.state = 'granted';
    const reported = service.reportOsPermissionIfChanged();
    await flush();
    expect(mockPost).toHaveBeenCalledTimes(1);

    releaseRegister();
    await Promise.all([registered, reported]);
    expect(sentPermissions()).toEqual(['denied', 'granted']);
  });

  it('two reports asked together send one write', async () => {
    await service.registerDevice();
    mockPost.mockClear();
    phone.state = 'refusedOnce';

    await Promise.all([
      service.reportOsPermissionIfChanged(),
      service.reportOsPermissionIfChanged(),
    ]);
    expect(sentPermissions()).toEqual(['denied']);
  });

  it('a report asked during a report reads again after it (last value wins)', async () => {
    await service.registerDevice();
    mockPost.mockClear();
    phone.state = 'refusedOnce';
    const release = heldPost();
    const first = service.reportOsPermissionIfChanged();
    await flush();

    phone.state = 'granted';
    const second = service.reportOsPermissionIfChanged();
    release();
    await Promise.all([first, second]);
    expect(sentPermissions()).toEqual(['denied', 'granted']);
  });
});

describe('sign-out', () => {
  const deleteCall = () =>
    mockDelete.mock.calls[0]?.[1] as
      { headers: Record<string, string>; data: { deviceToken: string } } | undefined;

  it('sends the DELETE with the access token the path handed it, never reading the Keychain', async () => {
    await service.registerDevice();
    mockAccessToken.mockClear();
    await signOut('jwt-at-sign-out');
    expect(deleteCall()?.headers['Authorization']).toBe('Bearer jwt-at-sign-out');
    expect(mockAccessToken).not.toHaveBeenCalled();
  });

  it('sends the FCM token the registration got, without asking Firebase again', async () => {
    await service.registerDevice();
    mockGetToken.mockClear();
    await signOut();
    expect(deleteCall()?.data.deviceToken).toBe('fcm-token');
    expect(mockGetToken).not.toHaveBeenCalled();
  });

  it('does no work until the path has cleared the session', async () => {
    await service.registerDevice();
    let release!: () => void;
    const signedOut = signOut('jwt', new Promise<void>(resolve => (release = resolve)));
    await flush();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockDeleteToken).not.toHaveBeenCalled();

    release();
    await signedOut;
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDeleteToken).toHaveBeenCalledTimes(1);
  });

  it('deletes the FCM token after the DELETE, so nothing the server holds can reach the phone', async () => {
    const order: string[] = [];
    mockDelete.mockImplementationOnce(async () => {
      order.push('device-unlink');
      return { data: {} };
    });
    mockDeleteToken.mockImplementationOnce(async () => {
      order.push('deleteToken');
    });
    await service.registerDevice();
    await signOut();
    expect(order).toEqual(['device-unlink', 'deleteToken']);
  });

  it.each([
    [
      'the DELETE fails',
      (): void => {
        mockDelete.mockRejectedValueOnce(new Error('offline'));
      },
      'jwt',
    ],
    ['the path handed no access token (refused or revoked)', (): void => undefined, null],
  ] as const)('still deletes the FCM token when %s', async (_case, arrange, token) => {
    await service.registerDevice();
    arrange();
    await signOut(token);
    expect(mockDeleteToken).toHaveBeenCalledTimes(1);
  });

  it('without an access token sends no DELETE', async () => {
    await service.registerDevice();
    await signOut(null);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('with no FCM token known in this launch sends no DELETE and asks Firebase for none', async () => {
    await signOut('jwt');
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockGetToken).not.toHaveBeenCalled();
    expect(mockDeleteToken).toHaveBeenCalledTimes(1);
  });

  it('a failed token delete is logged, never thrown', async () => {
    mockDeleteToken.mockRejectedValueOnce(new Error('native'));
    await service.registerDevice();
    await expect(signOut()).resolves.toBeUndefined();
  });

  it('two paths ending the same session share one unlink, with the token one of them had', async () => {
    await service.registerDevice();
    await Promise.all([signOut(null), signOut('jwt')]);
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(deleteCall()?.headers['Authorization']).toBe('Bearer jwt');
    expect(mockDeleteToken).toHaveBeenCalledTimes(1);
  });

  it('a later sign-in and sign-out unlink again', async () => {
    await service.registerDevice();
    await signOut();
    await service.registerDevice();
    await signOut();
    expect(mockDelete).toHaveBeenCalledTimes(2);
    expect(mockDeleteToken).toHaveBeenCalledTimes(2);
  });

  it('a sign-in while the unlink runs registers after it, with a new FCM token, and is left alone', async () => {
    await service.registerDevice();
    mockPost.mockClear();
    let releaseDelete!: () => void;
    mockDelete.mockImplementationOnce(
      () => new Promise(resolve => (releaseDelete = () => resolve({ data: {} }))),
    );
    const signedOut = signOut();
    await flush();

    // The user signs in again before the DELETE answers.
    mockGetToken.mockResolvedValue('fcm-new');
    const signedIn = service.registerDevice();
    await flush();
    expect(mockPost).not.toHaveBeenCalled();

    releaseDelete();
    await Promise.all([signedOut, signedIn]);
    expect(mockDeleteToken).toHaveBeenCalledTimes(1);
    expect(sentTokens()).toEqual(['fcm-new']);
    expect(mockDeleteToken.mock.invocationCallOrder[0]).toBeLessThan(
      mockPost.mock.invocationCallOrder[0]!,
    );
    expect(isDeviceRegistered()).toBe(true);
  });

  it('right after sign-in drops the registration not yet sent', async () => {
    void service.registerDevice();
    await signOut();
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockDeleteToken).toHaveBeenCalledTimes(1);
  });

  it('a write that lands after it does not count for the next account reports', async () => {
    const release = heldPost();
    void service.registerDevice(); // account A: "granted", in flight
    await flush();
    const signedOut = signOut();
    release();
    await signedOut;

    // Account B's registration cannot read the permission: the next report must send it.
    mockPost.mockClear();
    mockCheck.mockRejectedValueOnce(new Error('native'));
    await service.registerDevice();
    await service.reportOsPermissionIfChanged();
    expect(sentPermissions()).toEqual([undefined, 'granted']);
  });

  it('waits for a write in flight before the DELETE', async () => {
    await service.registerDevice();
    phone.state = 'refusedOnce';
    const release = heldPost();
    void service.reportOsPermissionIfChanged();
    await flush();

    const signedOut = signOut();
    await flush();
    expect(mockDelete).not.toHaveBeenCalled();

    release();
    await signedOut;
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it('drops a report queued before it', async () => {
    await service.registerDevice();
    mockPost.mockClear();
    const release = heldPost();
    phone.state = 'refusedOnce';
    void service.reportOsPermissionIfChanged(); // in flight
    await flush();
    phone.state = 'granted';
    void service.reportOsPermissionIfChanged(); // queued
    const signedOut = signOut();
    release();
    await signedOut;
    expect(sentPermissions()).toEqual(['denied']);
  });

  it('forgets what was reported: the next account reports even the same value', async () => {
    await service.registerDevice(); // account A: granted
    await signOut();
    mockPost.mockClear();

    // Account B's registration cannot read the permission.
    mockCheck.mockRejectedValueOnce(new Error('native'));
    await service.registerDevice();
    expect(mockPost.mock.calls[0]?.[1]).not.toHaveProperty('osPermission');

    await service.reportOsPermissionIfChanged();
    expect(sentPermissions()).toEqual([undefined, 'granted']);
  });
});

describe('the "registered" marker (an unfinished sign-out is finished at the next launch)', () => {
  it('is set when the server takes a registration, not when it refuses it', async () => {
    mockPost.mockRejectedValueOnce(new Error('offline'));
    await service.registerDevice();
    expect(isDeviceRegistered()).toBe(false);
    await service.registerDevice();
    expect(isDeviceRegistered()).toBe(true);
  });

  it('is cleared when the FCM token is deleted on the phone, and kept when that fails', async () => {
    await service.registerDevice();
    mockDeleteToken.mockRejectedValueOnce(new Error('offline'));
    await signOut();
    expect(isDeviceRegistered()).toBe(true);

    // The next launch finds the app signed out.
    await service.cleanUpSignedOutDevice();
    expect(mockDeleteToken).toHaveBeenCalledTimes(2);
    expect(isDeviceRegistered()).toBe(false);
  });

  describe('cleanUpSignedOutDevice (the app is signed out, whatever the source)', () => {
    it('set by an earlier launch: deletes the FCM token, with no DELETE and no getToken', async () => {
      markDeviceRegistered();
      await service.cleanUpSignedOutDevice();
      expect(mockDeleteToken).toHaveBeenCalledTimes(1);
      expect(mockDelete).not.toHaveBeenCalled();
      expect(mockGetToken).not.toHaveBeenCalled();
      expect(isDeviceRegistered()).toBe(false);
    });

    it('not set (never registered, or already deleted): asks Firebase for nothing', async () => {
      await service.cleanUpSignedOutDevice();
      expect(mockGetToken).not.toHaveBeenCalled();
      expect(mockDeleteToken).not.toHaveBeenCalled();
    });

    it('signed in during this launch with no sign-out path since: signs the device out, with no DELETE', async () => {
      await service.registerDevice();
      await service.cleanUpSignedOutDevice();
      expect(mockDelete).not.toHaveBeenCalled();
      expect(mockDeleteToken).toHaveBeenCalledTimes(1);
      // Signed out: a report now sends nothing.
      phone.state = 'refusedOnce';
      mockPost.mockClear();
      await service.reportOsPermissionIfChanged();
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('while a sign-out path is unlinking: adds nothing', async () => {
      await service.registerDevice();
      await Promise.all([signOut(), service.cleanUpSignedOutDevice()]);
      expect(mockDelete).toHaveBeenCalledTimes(1);
      expect(mockDeleteToken).toHaveBeenCalledTimes(1);
    });

    it('called twice at once deletes once', async () => {
      markDeviceRegistered();
      await Promise.all([service.cleanUpSignedOutDevice(), service.cleanUpSignedOutDevice()]);
      expect(mockDeleteToken).toHaveBeenCalledTimes(1);
    });
  });
});

describe('a Firebase call or the DELETE that never answers does not hold the writes behind it', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const never = <T>() => new Promise<T>(() => undefined);

  it('a hung getToken: the next registration goes out once its time is up', async () => {
    mockGetToken.mockImplementationOnce(never);
    void service.registerDevice();
    const next = service.registerDevice();
    await jest.advanceTimersByTimeAsync(DEVICE_CALL_TIMEOUT_MS - 1);
    expect(mockPost).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await next;
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('a hung DELETE: the token is still deleted, and a sign-in registers after', async () => {
    await service.registerDevice();
    mockPost.mockClear();
    mockDelete.mockImplementationOnce(never);
    void signOut();
    const signedIn = service.registerDevice();
    await jest.advanceTimersByTimeAsync(DEVICE_CALL_TIMEOUT_MS);
    await signedIn;
    expect(mockDeleteToken).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('a hung deleteToken: a sign-in registers once its time is up; the marker stays', async () => {
    await service.registerDevice();
    mockPost.mockClear();
    mockDeleteToken.mockImplementationOnce(never);
    void signOut();
    await jest.advanceTimersByTimeAsync(DEVICE_CALL_TIMEOUT_MS);
    expect(isDeviceRegistered()).toBe(true);

    await service.registerDevice();
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('a deleteToken that lands after its time, once signed in again: the new sign-in registers again', async () => {
    await service.registerDevice();
    let landDelete!: () => void;
    mockDeleteToken.mockImplementationOnce(
      () => new Promise<void>(resolve => (landDelete = resolve)),
    );
    void signOut();
    await jest.advanceTimersByTimeAsync(DEVICE_CALL_TIMEOUT_MS);
    await service.registerDevice(); // may have got the very token being deleted
    mockPost.mockClear();

    mockGetToken.mockResolvedValue('fcm-after-delete');
    landDelete();
    await jest.advanceTimersByTimeAsync(0);
    await flush();
    expect(sentTokens()).toEqual(['fcm-after-delete']);
  });

  it('a path that never releases its sign-out: the work runs once its time is up', async () => {
    await service.registerDevice();
    void service.signOutDevice('jwt', never<void>());
    await jest.advanceTimersByTimeAsync(SIGN_OUT_START_TIMEOUT_MS - 1);
    expect(mockDeleteToken).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await flush();
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDeleteToken).toHaveBeenCalledTimes(1);
  });
});

describe('a refreshed FCM token', () => {
  let refresh: (token: string) => void;
  beforeEach(() => {
    service.initialize(jest.fn());
    refresh = mockOnTokenRefresh.mock.calls.at(-1)![1];
  });
  afterEach(() => service.cleanup());

  it('is registered while signed in, with the permission and the Offers channel read now', async () => {
    await service.registerDevice();
    mockPost.mockClear();
    // The new token's hash is new to the server: it has no channel state for it yet.
    phone.offersChannel = { importance: 'none' };
    refresh('new-token');
    await flush();
    await service.reportOsPermissionIfChanged();
    expect(mockPost.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        deviceToken: 'new-token',
        osPermission: 'granted',
        offersChannel: 'disabled',
      }),
    );
  });

  it('is dropped when the sign-out comes before its turn', async () => {
    await service.registerDevice();
    phone.state = 'refusedOnce';
    const release = heldPost();
    void service.reportOsPermissionIfChanged(); // in flight
    await flush();
    mockPost.mockClear();

    refresh('new-token'); // queued behind it
    const signedOut = signOut();
    release();
    await signedOut;
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('is not registered while signed out', async () => {
    refresh('new-token');
    await flush();
    expect(mockPost).not.toHaveBeenCalled();
  });
});
