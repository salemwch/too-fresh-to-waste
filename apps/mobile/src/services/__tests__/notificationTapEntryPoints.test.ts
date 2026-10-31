/**
 * A background tap and a cold-start tap take the same path as the foreground
 * toast: `openFromNotification`, which reports the open and then navigates.
 * Neither handler navigates on its own any more.
 */
jest.mock('react-native-permissions', () => ({
  checkNotifications: jest.fn(),
  requestNotifications: jest.fn(),
  RESULTS: {
    GRANTED: 'granted',
    DENIED: 'denied',
    BLOCKED: 'blocked',
    UNAVAILABLE: 'unavailable',
    LIMITED: 'limited',
  },
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

const mockOnOpened = jest.fn();
const mockInitial = jest.fn();
jest.mock('@react-native-firebase/messaging', () => ({
  getMessaging: jest.fn(),
  getToken: jest.fn(),
  onMessage: jest.fn(() => jest.fn()),
  onNotificationOpenedApp: (...args: unknown[]) => mockOnOpened(...args),
  getInitialNotification: (...args: unknown[]) => mockInitial(...args),
  isDeviceRegisteredForRemoteMessages: jest.fn(() => true),
  registerDeviceForRemoteMessages: jest.fn(),
  onTokenRefresh: jest.fn(() => jest.fn()),
}));

const mockOpen = jest.fn();
jest.mock('@/features/notifications/services/notificationTap', () => ({
  openFromNotification: (...args: unknown[]) => mockOpen(...args),
}));

const mockNavigate = jest.fn();
jest.mock('@/navigation/navigationRef', () => ({
  navigateFromNotification: (...args: unknown[]) => mockNavigate(...args),
}));

import { notificationService } from '../NotificationService';

const DATA = {
  trigger: 'favorite_back',
  offerId: 'fedcba9876543210fedcba98',
  sendId: '0123456789abcdef01234567',
};

beforeEach(() => {
  mockOpen.mockReset();
  mockNavigate.mockReset();
  mockOnOpened.mockReset();
  mockInitial.mockReset();
});

describe('notification tap entry points', () => {
  it('a background tap goes through openFromNotification with the push data', () => {
    notificationService.initialize(jest.fn());
    const onOpened = mockOnOpened.mock.calls[0]?.[1] as (m: { data?: object }) => void;

    onOpened({ data: DATA });

    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen).toHaveBeenCalledWith(DATA);
    expect(mockNavigate).not.toHaveBeenCalled();
    notificationService.cleanup();
  });

  it('a background tap with no data still opens (the default screen)', () => {
    notificationService.initialize(jest.fn());
    const onOpened = mockOnOpened.mock.calls[0]?.[1] as (m: { data?: object }) => void;

    onOpened({});

    expect(mockOpen).toHaveBeenCalledWith({});
    notificationService.cleanup();
  });

  it('a cold-start tap goes through openFromNotification with the push data', async () => {
    mockInitial.mockResolvedValue({ data: DATA });

    await notificationService.handleKilledStateNotification();

    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen).toHaveBeenCalledWith(DATA);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('a cold start not caused by a tap opens nothing', async () => {
    mockInitial.mockResolvedValue(null);

    await notificationService.handleKilledStateNotification();

    expect(mockOpen).not.toHaveBeenCalled();
  });
});
