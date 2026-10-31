/**
 * When the sign-in notification prompt is spent, and when it must not be.
 *
 * Android 13+ shows the POST_NOTIFICATIONS dialog at most twice; after the
 * second "Don't allow" only the phone's settings can change it. Below 13 there
 * is no dialog. So the prompt is spent only when Android can still show it,
 * and after sign-in, where order updates and pickup reminders are something
 * the user can recognise as theirs (it used to fire at startup, before
 * sign-in).
 *
 * The phone is `fakeNotificationPhone`: it answers only what
 * react-native-permissions 5.6.2 answers (a check never says `blocked` on
 * Android).
 */

jest.mock(
  'react-native-permissions',
  () => jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule,
);

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

// Ships untranspiled ESM, and none of it is exercised here.
jest.mock('@react-native-firebase/messaging', () => ({
  getMessaging: jest.fn(),
  getToken: jest.fn(),
  onMessage: jest.fn(() => jest.fn()),
  onNotificationOpenedApp: jest.fn(() => jest.fn()),
  getInitialNotification: jest.fn(),
  isDeviceRegisteredForRemoteMessages: jest.fn(() => true),
  registerDeviceForRemoteMessages: jest.fn(),
  setBackgroundMessageHandler: jest.fn(),
  deleteToken: jest.fn(),
  onTokenRefresh: jest.fn(() => jest.fn()),
}));

jest.mock('@/navigation/navigationRef', () => ({
  navigateFromNotification: jest.fn(),
}));

import { checkNotifications, requestNotifications } from 'react-native-permissions';

import { PERMISSION_REQUEST_RECORD_KEY } from '@/features/notifications/services/notificationPermission';
import { mmkvStorage } from '@/storage/mmkv';
import { givenPhone } from '@/test-utils/fakeNotificationPhone';

import { notificationService } from '../NotificationService';

const mockCheck = checkNotifications as jest.Mock;
const mockRequest = requestNotifications as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mmkvStorage.remove(PERMISSION_REQUEST_RECORD_KEY);
});

describe('notificationService.ensurePermission', () => {
  describe('spends the prompt only when Android can still show it', () => {
    it.each([
      ['never asked', 'notAsked'],
      ['refused once', 'refusedOnce'],
    ] as const)('prompts when %s, and reports the answer', async (_label, state) => {
      const phone = givenPhone({ state, answer: 'allow' });
      await expect(notificationService.ensurePermission()).resolves.toBe(true);
      expect(phone.dialogs).toBe(1);
    });

    it('reports a refusal in the dialog as not granted', async () => {
      givenPhone({ state: 'notAsked', answer: 'deny' });
      await expect(notificationService.ensurePermission()).resolves.toBe(false);
    });

    it('does not prompt again once a request answered blocked', async () => {
      // The Android 13+ dead end: the check still says "denied", only the
      // recorded answer of the last request tells it apart.
      givenPhone({ state: 'refusedOnce', answer: 'deny' });
      await notificationService.ensurePermission();
      mockRequest.mockClear();

      await expect(notificationService.ensurePermission()).resolves.toBe(false);
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it('does not prompt below Android 13, where no dialog exists', async () => {
      givenPhone({ api: 31, state: 'refusedForGood' });
      await expect(notificationService.ensurePermission()).resolves.toBe(false);
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it('does not prompt when the device has no notification permission', async () => {
      givenPhone({ state: 'notAsked', unsupported: true });
      await expect(notificationService.ensurePermission()).resolves.toBe(false);
      expect(mockRequest).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['Android 14', {}],
    ['Android 12', { api: 31 }],
  ])('reports granted without prompting (%s)', async (_label, extra) => {
    givenPhone({ state: 'granted', ...extra });
    await expect(notificationService.ensurePermission()).resolves.toBe(true);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  describe('failure paths leave notifications off rather than throwing', () => {
    it('returns false when the status check fails', async () => {
      // Called during sign-in; a rejection here must not break that flow.
      givenPhone({ state: 'notAsked' });
      mockCheck.mockRejectedValueOnce(new Error('native module unavailable'));
      await expect(notificationService.ensurePermission()).resolves.toBe(false);
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it('returns false when the prompt itself fails', async () => {
      givenPhone({ state: 'notAsked' });
      mockRequest.mockRejectedValueOnce(new Error('activity not attached'));
      await expect(notificationService.ensurePermission()).resolves.toBe(false);
    });
  });
});
