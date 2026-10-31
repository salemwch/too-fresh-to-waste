/**
 * The device's push registration follows the sign-in (App.tsx only calls this
 * hook). The real NotificationService runs; the seams are HTTP (axios), the
 * phone (`fakeNotificationPhone`), Firebase messaging and AppState.
 *
 * Signing in never shows Android's notification dialog, for any role (owner
 * decision, spec open question 35): only a screen the user acted on asks.
 */

import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { AuthFlowState } from '@/features/auth/types';

jest.mock(
  'react-native-permissions',
  () => jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule,
);

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

const mockDeleteToken = jest.fn(() => Promise.resolve());
jest.mock('@react-native-firebase/messaging', () => ({
  getMessaging: jest.fn(),
  getToken: jest.fn(() => Promise.resolve('fcm-token')),
  onMessage: jest.fn(() => jest.fn()),
  onNotificationOpenedApp: jest.fn(() => jest.fn()),
  getInitialNotification: jest.fn(),
  isDeviceRegisteredForRemoteMessages: jest.fn(() => true),
  registerDeviceForRemoteMessages: jest.fn(),
  onTokenRefresh: jest.fn(() => jest.fn()),
  deleteToken: () => mockDeleteToken(),
}));

jest.mock('@/features/notifications/services/notificationTap', () => ({
  openFromNotification: jest.fn(),
}));

jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: { getAccessToken: () => Promise.resolve('jwt') },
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

import { PERMISSION_REQUEST_RECORD_KEY } from '@/features/notifications/services/notificationPermission';
import { mmkvStorage } from '@/storage/mmkv';
import { notificationService } from '@/services/NotificationService';
import { givenPhone } from '@/test-utils/fakeNotificationPhone';

import { useNotificationSession } from '../useNotificationSession';

let appStateListeners: ((s: AppStateStatus) => void)[] = [];

beforeEach(async () => {
  jest.clearAllMocks();
  mmkvStorage.remove(PERMISSION_REQUEST_RECORD_KEY);
  mockPost.mockResolvedValue({ data: {} });
  mockDelete.mockResolvedValue({ data: {} });
  appStateListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, listener) => {
    appStateListeners.push(listener as (s: AppStateStatus) => void);
    return {
      remove: () => {
        appStateListeners = appStateListeners.filter(l => l !== listener);
      },
    } as ReturnType<typeof AppState.addEventListener>;
  });
  givenPhone({ state: 'granted' });
  await notificationService.unregisterDevice();
  jest.clearAllMocks();
});

const sent = () =>
  mockPost.mock.calls.map(call => (call[1] as Record<string, unknown>)['osPermission']);

/** Lets the queued writes run. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
  });
}

function renderSession(initial: AuthFlowState) {
  return renderHook(({ flow }: { flow: AuthFlowState }) => useNotificationSession(flow), {
    initialProps: { flow: initial },
  });
}

describe('signing in', () => {
  it.each([
    ['never asked', { state: 'notAsked' }, 'denied'],
    ['refused once', { state: 'refusedOnce' }, 'denied'],
    ['refused for good', { state: 'refusedForGood' }, 'denied'],
    ['allowed', { state: 'granted' }, 'granted'],
    ['Android 12, notifications off', { api: 31, state: 'refusedForGood' }, 'denied'],
    ['iOS, never asked', { os: 'ios', state: 'notAsked' }, 'denied'],
    ['no notification permission', { state: 'notAsked', unsupported: true }, 'unknown'],
  ] as const)(
    'registers with the current permission and shows no dialog (%s)',
    async (_label, options, reported) => {
      const phone = givenPhone(options);
      renderSession(AuthFlowState.AUTHENTICATED);
      await settle();
      expect(phone.dialogs).toBe(0);
      expect(phone.rationales).toBe(0);
      expect(sent()).toEqual([reported]);
      expect(mockPost.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({ deviceToken: 'fcm-token' }),
      );
    },
  );

  it('shows no dialog however often the sign-in state comes back (refresh, rehydration)', async () => {
    const phone = givenPhone({ state: 'notAsked' });
    const { rerender } = renderSession(AuthFlowState.AUTHENTICATED);
    await settle();
    rerender({ flow: AuthFlowState.SESSION_EXPIRED });
    rerender({ flow: AuthFlowState.AUTHENTICATED });
    await settle();
    expect(phone.dialogs).toBe(0);
  });

  it('does nothing while signed out', async () => {
    const phone = givenPhone({ state: 'notAsked' });
    renderSession(AuthFlowState.UNAUTHENTICATED);
    await settle();
    expect(phone.dialogs).toBe(0);
    expect(mockPost).not.toHaveBeenCalled();
  });
});

describe('returning to the app', () => {
  it('reports a permission changed in the phone settings, only while signed in', async () => {
    const phone = givenPhone({ state: 'granted' });
    const { rerender } = renderSession(AuthFlowState.AUTHENTICATED);
    await settle();
    mockPost.mockClear();

    phone.state = 'refusedOnce';
    act(() => appStateListeners.forEach(l => l('active')));
    await settle();
    expect(sent()).toEqual(['denied']);

    rerender({ flow: AuthFlowState.UNAUTHENTICATED });
    await settle();
    mockPost.mockClear();
    phone.state = 'granted';
    act(() => appStateListeners.forEach(l => l('active')));
    await settle();
    expect(mockPost).not.toHaveBeenCalled();
  });
});

describe('signing out', () => {
  it.each([AuthFlowState.UNAUTHENTICATED, AuthFlowState.SESSION_EXPIRED])(
    'unlinks the device and deletes its FCM token (%s)',
    async flow => {
      const { rerender } = renderSession(AuthFlowState.AUTHENTICATED);
      await settle();
      rerender({ flow });
      await settle();
      expect(mockDelete).toHaveBeenCalledTimes(1);
      expect(mockDeleteToken).toHaveBeenCalledTimes(1);
    },
  );

  it('does not unlink again after a sign-out path already did', async () => {
    const { rerender } = renderSession(AuthFlowState.AUTHENTICATED);
    await settle();
    await act(() => notificationService.unregisterDevice());
    jest.clearAllMocks();
    rerender({ flow: AuthFlowState.UNAUTHENTICATED });
    await settle();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockDeleteToken).not.toHaveBeenCalled();
  });

  it('a launch that starts signed out asks Firebase for nothing', async () => {
    renderSession(AuthFlowState.UNAUTHENTICATED);
    await settle();
    expect(getToken).not.toHaveBeenCalled();
    expect(mockDeleteToken).not.toHaveBeenCalled();
  });

  it('does nothing on the states in between (verification, MFA)', async () => {
    renderSession(AuthFlowState.MFA_REQUIRED);
    await settle();
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });
});
