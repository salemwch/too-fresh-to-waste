/**
 * The two ways out of recovery. Both install the new stores in place (RNRestart
 * keeps the JS context, so nothing would re-run the bootstrap), a failed
 * attempt leaves the session on the stores it already had, and only one runs
 * at a time.
 */

import * as Sentry from '@sentry/react-native';

import {
  installTestStorage,
  memoryStores,
  openedStorage,
  READY_HEALTH,
  recoveryHealth,
} from '@/test-utils/storageFixtures';

import { resetSavedData, retryStorage } from '../recovery';
import { getStorageHealth, getStores } from '../storageRuntime';

import type { OpenedStorage } from '../bootstrap';

const mockOpenStorage = jest.fn<Promise<OpenedStorage>, []>();
const mockResetStorage = jest.fn<Promise<void>, []>();

jest.mock('../bootstrap', () => ({
  openStorage: () => mockOpenStorage(),
  resetStorage: () => mockResetStorage(),
}));

const captureMessage = jest.mocked(Sentry.captureMessage);

const startInRecovery = () => installTestStorage(recoveryHealth('key-missing'));

beforeEach(() => {
  mockOpenStorage.mockReset();
  mockResetStorage.mockReset();
  captureMessage.mockClear();
});

describe('retryStorage', () => {
  it('moves the running app onto the opened stores when the key works now', async () => {
    startInRecovery();
    const opened = memoryStores();
    mockOpenStorage.mockResolvedValue(openedStorage(READY_HEALTH, opened));

    await expect(retryStorage()).resolves.toEqual(READY_HEALTH);

    expect(getStores()).toBe(opened);
    expect(getStorageHealth()).toEqual(READY_HEALTH);
  });

  it('keeps the session stores and reports the new reason when still locked', async () => {
    const session = startInRecovery();
    mockOpenStorage.mockResolvedValue(openedStorage(recoveryHealth('secure-storage-unavailable')));

    await retryStorage();

    expect(getStores()).toBe(session);
    expect(getStorageHealth()).toEqual(recoveryHealth('secure-storage-unavailable'));
  });

  it('opens once when tapped twice: the second call shares the first', async () => {
    startInRecovery();
    let finish: (value: OpenedStorage) => void = () => undefined;
    mockOpenStorage.mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      }),
    );

    const first = retryStorage();
    const second = retryStorage();
    finish(openedStorage(READY_HEALTH));

    await expect(Promise.all([first, second])).resolves.toEqual([READY_HEALTH, READY_HEALTH]);
    expect(mockOpenStorage).toHaveBeenCalledTimes(1);
  });

  it('does nothing when storage is already open', async () => {
    installTestStorage(READY_HEALTH);

    await expect(retryStorage()).resolves.toEqual(READY_HEALTH);
    expect(mockOpenStorage).not.toHaveBeenCalled();
  });

  it('reports a migration the retry did: the startup report has already run', async () => {
    startInRecovery();
    mockOpenStorage.mockResolvedValue({
      ...openedStorage(READY_HEALTH),
      diagnostics: { migrated: true, legacyPending: false },
    });

    await retryStorage();

    expect(captureMessage).toHaveBeenCalledWith(
      '[Storage] Build-key stores migrated',
      expect.objectContaining({ level: 'info' }),
    );
  });

  it('reports nothing for a retry still locked: it runs on every foreground', async () => {
    startInRecovery();
    mockOpenStorage.mockResolvedValue(openedStorage(recoveryHealth('secure-storage-unavailable')));

    await retryStorage();

    expect(captureMessage).not.toHaveBeenCalled();
  });
});

describe('resetSavedData', () => {
  it('empties first, then opens like a fresh install', async () => {
    startInRecovery();
    const order: string[] = [];
    mockResetStorage.mockImplementation(async () => {
      order.push('reset');
    });
    const fresh = memoryStores();
    mockOpenStorage.mockImplementation(async () => {
      order.push('reopen');
      return openedStorage(READY_HEALTH, fresh);
    });

    await expect(resetSavedData()).resolves.toEqual(READY_HEALTH);

    expect(order).toEqual(['reset', 'reopen']);
    expect(getStores()).toBe(fresh);
  });

  it('opens nothing and keeps the session when the reset fails', async () => {
    const session = startInRecovery();
    mockResetStorage.mockRejectedValue(new Error('Keystore unavailable'));

    await expect(resetSavedData()).rejects.toThrow('Keystore unavailable');

    expect(mockOpenStorage).not.toHaveBeenCalled();
    expect(getStores()).toBe(session);
  });

  it('refuses to empty storage that a retry has already opened', async () => {
    startInRecovery();
    mockOpenStorage.mockResolvedValue(openedStorage(READY_HEALTH));
    await retryStorage();

    // A confirmation dialog left open across the successful retry.
    await expect(resetSavedData()).resolves.toEqual(READY_HEALTH);

    expect(mockResetStorage).not.toHaveBeenCalled();
  });

  it('waits for a retry in flight instead of racing it', async () => {
    startInRecovery();
    let finish: (value: OpenedStorage) => void = () => undefined;
    mockOpenStorage.mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      }),
    );

    const retry = retryStorage();
    const reset = resetSavedData();
    finish(openedStorage(READY_HEALTH));
    await Promise.all([retry, reset]);

    expect(mockResetStorage).not.toHaveBeenCalled();
  });
});
