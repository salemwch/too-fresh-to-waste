/**
 * The sign-out's device unlink is never waited for and never throws: the path
 * hands over its token at once, and the unlink's work waits for the path's
 * `start`. A failure to start or a rejected unlink is logged, never thrown and
 * never left unhandled.
 */

const mockSignOutDevice = jest.fn<Promise<void>, [string | null, Promise<void>]>();
jest.mock('@/services/NotificationService', () => ({
  notificationService: {
    signOutDevice: (token: string | null, ready: Promise<void>) => mockSignOutDevice(token, ready),
  },
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import { Logger } from '@/utils/logger';

import { beginDeviceSignOut } from '../deviceSignOut';

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

beforeEach(() => {
  jest.clearAllMocks();
  mockSignOutDevice.mockResolvedValue(undefined);
});

describe('beginDeviceSignOut', () => {
  it('hands the token over at once and releases the work only at start', async () => {
    let released = false;
    mockSignOutDevice.mockImplementation(async (_token, ready) => {
      await ready;
      released = true;
    });

    const start = beginDeviceSignOut('jwt');
    expect(mockSignOutDevice).toHaveBeenCalledWith('jwt', expect.any(Promise));
    await flush();
    expect(released).toBe(false);

    start();
    await flush();
    expect(released).toBe(true);
    expect(Logger.warn).not.toHaveBeenCalled();
  });

  it('a second start changes nothing', async () => {
    const start = beginDeviceSignOut(null);
    start();
    expect(() => start()).not.toThrow();
    await flush();
    expect(mockSignOutDevice).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['rejects', () => mockSignOutDevice.mockRejectedValue(new Error('boom'))],
    [
      'throws',
      () =>
        mockSignOutDevice.mockImplementation(() => {
          throw new Error('native module missing');
        }),
    ],
  ])('returns a start and logs when the unlink %s', async (_case, arrange) => {
    arrange();
    const start = beginDeviceSignOut('jwt');
    start();
    await flush();
    expect(Logger.warn).toHaveBeenCalledTimes(1);
  });
});
