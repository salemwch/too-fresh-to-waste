/**
 * The device registration carries the phone's notification permission
 * (`osPermission`), and a resume re-registers only when it changed since the
 * last value the server took in this process. The seam is the HTTP call
 * (axios.post): the real service, permission mapping and bookkeeping run.
 */

jest.mock('react-native-permissions', () => ({
  checkNotifications: jest.fn(),
  requestNotifications: jest.fn(),
  RESULTS: {
    UNAVAILABLE: 'unavailable',
    BLOCKED: 'blocked',
    DENIED: 'denied',
    GRANTED: 'granted',
    LIMITED: 'limited',
  },
}));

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

const mockAccessToken = jest.fn<Promise<string | null>, []>(() => Promise.resolve('jwt'));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: { getAccessToken: () => mockAccessToken() },
}));

const mockPost = jest.fn();
jest.mock('axios', () => ({
  __esModule: true,
  default: { post: (...a: unknown[]) => mockPost(...a) },
}));

import { getToken } from '@react-native-firebase/messaging';
import { checkNotifications } from 'react-native-permissions';

import { notificationService as service } from '../NotificationService';

const mockCheck = checkNotifications as jest.MockedFunction<typeof checkNotifications>;
const mockGetToken = getToken as jest.MockedFunction<typeof getToken>;
const status = (s: string) =>
  ({ status: s, settings: {} }) as unknown as Awaited<ReturnType<typeof checkNotifications>>;

beforeEach(() => {
  jest.clearAllMocks();
  mockAccessToken.mockResolvedValue('jwt');
  mockPost.mockResolvedValue({ data: {} });
  mockGetToken.mockResolvedValue('fcm-token');
  // "The last value reported" is per process; the singleton is one process here,
  // so each test starts it again as a fresh launch would.
  (service as unknown as { _lastReportedOsPermission: null })._lastReportedOsPermission = null;
});

const sentBodies = () => mockPost.mock.calls.map(call => call[1] as Record<string, unknown>);

describe('registerTokenWithBackend', () => {
  it('sends the value it is given', async () => {
    await expect(service.registerTokenWithBackend('tok', 'denied')).resolves.toBe(true);
    expect(sentBodies()).toEqual([
      expect.objectContaining({ deviceToken: 'tok', osPermission: 'denied' }),
    ]);
    expect(mockCheck).not.toHaveBeenCalled();
  });

  it.each([
    ['granted', 'granted'],
    ['blocked', 'denied'],
    ['unavailable', 'unknown'],
  ])('reads the permission when not given: %s -> %s', async (osStatus, sent) => {
    mockCheck.mockResolvedValue(status(osStatus));
    await service.registerTokenWithBackend('tok');
    expect(sentBodies()[0]).toEqual(expect.objectContaining({ osPermission: sent }));
  });

  it('sends no osPermission rather than a guess when the read fails', async () => {
    mockCheck.mockRejectedValue(new Error('native'));
    await service.registerTokenWithBackend('tok');
    expect(sentBodies()[0]).not.toHaveProperty('osPermission');
    expect(sentBodies()[0]).toEqual(expect.objectContaining({ deviceToken: 'tok' }));
  });

  it('reports false and sends nothing without an access token', async () => {
    mockAccessToken.mockResolvedValue(null);
    await expect(service.registerTokenWithBackend('tok', 'granted')).resolves.toBe(false);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('reports false when the server refuses it', async () => {
    mockPost.mockRejectedValue(new Error('500'));
    await expect(service.registerTokenWithBackend('tok', 'granted')).resolves.toBe(false);
  });
});

describe('reportOsPermissionIfChanged (on resume)', () => {
  it('sends nothing when the permission is what the server last took', async () => {
    await service.registerTokenWithBackend('tok', 'granted');
    mockPost.mockClear();
    mockCheck.mockResolvedValue(status('granted'));

    await service.reportOsPermissionIfChanged();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('re-registers once when it changed, then not again for the same value', async () => {
    await service.registerTokenWithBackend('tok', 'granted');
    mockPost.mockClear();
    mockCheck.mockResolvedValue(status('blocked'));

    await service.reportOsPermissionIfChanged();
    await service.reportOsPermissionIfChanged();

    expect(sentBodies()).toEqual([
      expect.objectContaining({ deviceToken: 'fcm-token', osPermission: 'denied' }),
    ]);
  });

  it('sends when nothing was reported yet in this process', async () => {
    mockCheck.mockResolvedValue(status('granted'));
    await service.reportOsPermissionIfChanged();
    expect(sentBodies()).toEqual([expect.objectContaining({ osPermission: 'granted' })]);
  });

  it('retries a change the server did not take', async () => {
    await service.registerTokenWithBackend('tok', 'granted');
    mockCheck.mockResolvedValue(status('blocked'));
    mockPost.mockRejectedValueOnce(new Error('offline'));
    await service.reportOsPermissionIfChanged();

    mockPost.mockClear();
    await service.reportOsPermissionIfChanged();
    expect(sentBodies()).toEqual([expect.objectContaining({ osPermission: 'denied' })]);
  });

  it('sends nothing when the permission cannot be read', async () => {
    mockCheck.mockRejectedValue(new Error('native'));
    await service.reportOsPermissionIfChanged();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('sends nothing without an FCM token', async () => {
    mockCheck.mockResolvedValue(status('granted'));
    mockGetToken.mockRejectedValue(new Error('no play services'));
    await service.reportOsPermissionIfChanged();
    expect(mockPost).not.toHaveBeenCalled();
  });
});
