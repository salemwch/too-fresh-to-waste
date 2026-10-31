/**
 * The phone's notification permission, mapped once for the two readers: the
 * sheet and Settings (`access`) and the device registration (`osPermission`).
 * Driven from the library's own RESULTS, so a status added there and missed
 * here fails the "every status" row.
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

import { RESULTS, checkNotifications, requestNotifications } from 'react-native-permissions';

import {
  askNotificationPermission,
  permissionFromStatus,
  readNotificationPermission,
} from '../notificationPermission';

import type { PermissionStatus } from 'react-native-permissions';

const mockCheck = checkNotifications as jest.MockedFunction<typeof checkNotifications>;
const mockRequest = requestNotifications as jest.MockedFunction<typeof requestNotifications>;
const result = (status: string) =>
  ({ status, settings: {} }) as unknown as Awaited<ReturnType<typeof checkNotifications>>;

const EXPECTED: Record<PermissionStatus, { access: string; osPermission: string }> = {
  granted: { access: 'allowed', osPermission: 'granted' },
  limited: { access: 'allowed', osPermission: 'granted' },
  denied: { access: 'askable', osPermission: 'denied' },
  blocked: { access: 'blocked', osPermission: 'denied' },
  unavailable: { access: 'blocked', osPermission: 'unknown' },
};

beforeEach(() => jest.clearAllMocks());

describe('permissionFromStatus', () => {
  it('maps every status the library can return', () => {
    const statuses = Object.values(RESULTS);
    expect(statuses.sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))('%s -> %o', (status, expected) => {
    expect(permissionFromStatus(status as PermissionStatus)).toEqual(expected);
  });

  it('reads a status it does not know as "cannot tell", not as allowed', () => {
    expect(permissionFromStatus('provisional' as PermissionStatus)).toEqual({
      access: 'blocked',
      osPermission: 'unknown',
    });
  });
});

describe('readNotificationPermission', () => {
  it('returns the mapped status without asking', async () => {
    mockCheck.mockResolvedValue(result('denied'));
    await expect(readNotificationPermission()).resolves.toEqual(EXPECTED.denied);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('returns null when the native read fails', async () => {
    mockCheck.mockRejectedValue(new Error('no activity'));
    await expect(readNotificationPermission()).resolves.toBeNull();
  });
});

describe('askNotificationPermission', () => {
  it("returns Android's answer", async () => {
    mockRequest.mockResolvedValue(result('blocked'));
    await expect(askNotificationPermission()).resolves.toEqual(EXPECTED.blocked);
  });

  it('returns null when the request fails', async () => {
    mockRequest.mockRejectedValue(new Error('activity not attached'));
    await expect(askNotificationPermission()).resolves.toBeNull();
  });
});
