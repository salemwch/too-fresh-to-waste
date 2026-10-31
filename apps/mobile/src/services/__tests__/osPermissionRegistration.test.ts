/**
 * The device registration carries the phone's notification permission
 * (`osPermission`), and every later report goes through one serialized
 * reporter: one write at a time, each reading the permission at its turn, an
 * equal value skipped, nothing while signed out, and the sign-out's DELETE
 * after any write in flight. The seam is the HTTP call (axios): the real
 * service, permission mapping and bookkeeping run; the phone is
 * `fakeNotificationPhone` (only what react-native-permissions 5.6.2 answers).
 */

jest.mock(
  'react-native-permissions',
  () => jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule,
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

import { PERMISSION_REQUEST_RECORD_KEY } from '@/features/notifications/services/notificationPermission';
import { mmkvStorage } from '@/storage/mmkv';
import { givenPhone, type FakePhone } from '@/test-utils/fakeNotificationPhone';

import { notificationService as service } from '../NotificationService';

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
  // Each test starts signed out, as a fresh launch does.
  await service.unregisterDevice();
  jest.clearAllMocks();
});

const sentPermissions = () =>
  mockPost.mock.calls.map(call => (call[1] as Record<string, unknown>)['osPermission']);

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
  const deleteAuth = () =>
    (mockDelete.mock.calls[0]?.[1] as { headers: Record<string, string> } | undefined)?.headers[
      'Authorization'
    ];

  it('takes the access token when called: the DELETE still carries it once the credentials are gone', async () => {
    await service.registerDevice();
    phone.state = 'refusedOnce';
    const release = heldPost();
    void service.reportOsPermissionIfChanged(); // in flight: the DELETE waits for it
    await flush();

    const signedOut = service.unregisterDevice();
    mockAccessToken.mockResolvedValue(null); // the sign-out path cleared the Keychain
    release();
    await signedOut;
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(deleteAuth()).toBe('Bearer jwt');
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
    await service.unregisterDevice();
    expect(order).toEqual(['device-unlink', 'deleteToken']);
  });

  it.each([
    ['the DELETE fails', () => mockDelete.mockRejectedValueOnce(new Error('offline'))],
    ['there is no access token', () => mockAccessToken.mockResolvedValue(null)],
    ['there is no FCM token', () => mockGetToken.mockRejectedValueOnce(new Error('no token'))],
  ])('still deletes the FCM token when %s', async (_case, arrange) => {
    await service.registerDevice();
    arrange();
    await service.unregisterDevice();
    expect(mockDeleteToken).toHaveBeenCalledTimes(1);
  });

  it('without an access token sends no DELETE and does not ask for an FCM token', async () => {
    mockAccessToken.mockResolvedValue(null);
    await service.unregisterDevice();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockGetToken).not.toHaveBeenCalled();
  });

  it('a failed token delete is logged, never thrown', async () => {
    mockDeleteToken.mockRejectedValueOnce(new Error('native'));
    await service.registerDevice();
    await expect(service.unregisterDevice()).resolves.toBeUndefined();
  });

  it('two paths ending the same session share one unlink', async () => {
    await service.registerDevice();
    await Promise.all([service.unregisterDevice(), service.unregisterDevice()]);
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDeleteToken).toHaveBeenCalledTimes(1);
  });

  it('a later sign-in and sign-out unlink again', async () => {
    await service.registerDevice();
    await service.unregisterDevice();
    await service.registerDevice();
    await service.unregisterDevice();
    expect(mockDelete).toHaveBeenCalledTimes(2);
    expect(mockDeleteToken).toHaveBeenCalledTimes(2);
  });

  describe('unregisterIfSignedIn (the session hook, after the credentials are gone)', () => {
    it('does nothing when no sign-in happened in this launch', async () => {
      await service.unregisterIfSignedIn();
      expect(mockGetToken).not.toHaveBeenCalled();
      expect(mockDeleteToken).not.toHaveBeenCalled();
    });

    it('does nothing after a sign-out path already unlinked', async () => {
      await service.registerDevice();
      await service.unregisterDevice();
      jest.clearAllMocks();
      await service.unregisterIfSignedIn();
      expect(mockDelete).not.toHaveBeenCalled();
      expect(mockDeleteToken).not.toHaveBeenCalled();
    });

    it('signs the device out when the session ended without a sign-out path', async () => {
      await service.registerDevice();
      await service.unregisterIfSignedIn();
      expect(mockDelete).toHaveBeenCalledTimes(1);
      expect(mockDeleteToken).toHaveBeenCalledTimes(1);
    });
  });

  it('right after sign-in drops the registration not yet sent', async () => {
    void service.registerDevice();
    await service.unregisterDevice();
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it("a write that lands after it does not count for the next account's reports", async () => {
    const release = heldPost();
    void service.registerDevice(); // account A: "granted", in flight
    await flush();
    const signedOut = service.unregisterDevice();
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

    const signedOut = service.unregisterDevice();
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
    const signedOut = service.unregisterDevice();
    release();
    await signedOut;
    expect(sentPermissions()).toEqual(['denied']);
  });

  it('forgets what was reported: the next account reports even the same value', async () => {
    await service.registerDevice(); // account A: granted
    await service.unregisterDevice();
    mockPost.mockClear();

    // Account B's registration cannot read the permission.
    mockCheck.mockRejectedValueOnce(new Error('native'));
    await service.registerDevice();
    expect(mockPost.mock.calls[0]?.[1]).not.toHaveProperty('osPermission');

    await service.reportOsPermissionIfChanged();
    expect(sentPermissions()).toEqual([undefined, 'granted']);
  });
});

describe('a refreshed FCM token', () => {
  let refresh: (token: string) => void;
  beforeEach(() => {
    service.initialize(jest.fn());
    refresh = mockOnTokenRefresh.mock.calls.at(-1)![1];
  });
  afterEach(() => service.cleanup());

  it('is registered while signed in', async () => {
    await service.registerDevice();
    mockPost.mockClear();
    refresh('new-token');
    await flush();
    await service.reportOsPermissionIfChanged();
    expect(mockPost.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ deviceToken: 'new-token' }),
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
    const signedOut = service.unregisterDevice();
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
