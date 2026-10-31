/**
 * The sign-out's device unlink is bounded and never throws: a sign-out must
 * not hang on the network, and must not fail because the unlink did.
 */

const mockUnregister = jest.fn<Promise<void>, []>();
jest.mock('@/services/NotificationService', () => ({
  notificationService: { unregisterDevice: () => mockUnregister() },
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import { Logger } from '@/utils/logger';

import { SIGN_OUT_UNLINK_BUDGET_MS, unlinkDeviceForSignOut } from '../deviceSignOut';

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('unlinkDeviceForSignOut', () => {
  it('waits for the unlink to finish', async () => {
    let finished = false;
    mockUnregister.mockImplementation(async () => {
      await Promise.resolve();
      finished = true;
    });
    await unlinkDeviceForSignOut();
    expect(finished).toBe(true);
    expect(Logger.warn).not.toHaveBeenCalled();
  });

  it('gives up at the budget when the unlink hangs, and logs it', async () => {
    jest.useFakeTimers();
    mockUnregister.mockReturnValue(new Promise<void>(() => undefined));
    let done = false;
    const signingOut = unlinkDeviceForSignOut().then(() => {
      done = true;
    });

    await jest.advanceTimersByTimeAsync(SIGN_OUT_UNLINK_BUDGET_MS - 1);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await signingOut;
    expect(done).toBe(true);
    expect(Logger.warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['rejects', () => mockUnregister.mockRejectedValue(new Error('boom'))],
    [
      'throws',
      () =>
        mockUnregister.mockImplementation(() => {
          throw new Error('native module missing');
        }),
    ],
  ])('resolves and logs when the unlink %s', async (_case, arrange) => {
    arrange();
    await expect(unlinkDeviceForSignOut()).resolves.toBeUndefined();
    expect(Logger.warn).toHaveBeenCalledTimes(1);
  });
});
