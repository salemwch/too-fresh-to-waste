/**
 * The device's push registration follows the sign-in (App.tsx only calls this
 * hook). The real NotificationService runs; the seams are HTTP (axios), the
 * phone (`fakeNotificationPhone`) and AppState.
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

jest.mock('@react-native-firebase/messaging', () => ({
  getMessaging: jest.fn(),
  getToken: jest.fn(() => Promise.resolve('fcm-token')),
  onMessage: jest.fn(() => jest.fn()),
  onNotificationOpenedApp: jest.fn(() => jest.fn()),
  getInitialNotification: jest.fn(),
  isDeviceRegisteredForRemoteMessages: jest.fn(() => true),
  registerDeviceForRemoteMessages: jest.fn(),
  onTokenRefresh: jest.fn(() => jest.fn()),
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
  it('registers while the dialog is up, then reports the answer when the user taps Allow', async () => {
    const phone = givenPhone({ state: 'notAsked', answer: 'allow' });
    phone.holdDialog = true;
    renderSession(AuthFlowState.AUTHENTICATED);
    await settle();
    expect(sent()).toEqual(['denied']);
    expect(mockPost.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ deviceToken: 'fcm-token' }),
    );

    // No resume event is needed: the answer itself is reported.
    phone.closeDialog();
    await settle();
    expect(phone.dialogs).toBe(1);
    expect(sent()).toEqual(['denied', 'granted']);
  });

  it('a refusal is reported too: nothing more after the registration said denied', async () => {
    givenPhone({ state: 'notAsked', answer: 'deny' });
    renderSession(AuthFlowState.AUTHENTICATED);
    await settle();
    expect(sent()).toEqual(['denied']);
  });

  it('asks once per launch, however often the sign-in state comes back', async () => {
    const phone = givenPhone({ state: 'notAsked', answer: 'deny' });
    const { rerender } = renderSession(AuthFlowState.AUTHENTICATED);
    await settle();
    rerender({ flow: AuthFlowState.SESSION_EXPIRED });
    rerender({ flow: AuthFlowState.AUTHENTICATED });
    await settle();
    expect(phone.dialogs).toBe(1);
  });

  it('does not ask while signed out', async () => {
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
    'unregisters the device (%s)',
    async flow => {
      const { rerender } = renderSession(AuthFlowState.AUTHENTICATED);
      await settle();
      rerender({ flow });
      await settle();
      expect(mockDelete).toHaveBeenCalledTimes(1);
    },
  );

  it('does nothing on the states in between (verification, MFA)', async () => {
    renderSession(AuthFlowState.MFA_REQUIRED);
    await settle();
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });
});
