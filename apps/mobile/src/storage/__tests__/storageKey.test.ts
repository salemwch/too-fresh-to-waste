/**
 * The install key: how it is generated, and how the keystore's three answers
 * (a key, no key, an error) are told apart. "No key" lets the bootstrap create
 * one; an error must never be mistaken for it.
 */

import * as Keychain from 'react-native-keychain';

import {
  deleteStorageKey,
  generateStorageKey,
  KEYSTORE_RETRY_DELAYS_MS,
  readStorageKey,
  SecureStorageUnavailableError,
  STORAGE_KEY_LENGTH,
  STORAGE_KEY_SERVICE,
  writeStorageKey,
} from '../storageKey';

jest.mock('react-native-keychain', () => ({
  ACCESSIBLE: { AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'AccessibleAfterFirstUnlockThisDeviceOnly' },
  getGenericPassword: jest.fn(),
  setGenericPassword: jest.fn(),
  resetGenericPassword: jest.fn(),
}));

const getGenericPassword = Keychain.getGenericPassword as jest.Mock;
const setGenericPassword = Keychain.setGenericPassword as jest.Mock;
const resetGenericPassword = Keychain.resetGenericPassword as jest.Mock;

const VALID_KEY = 'abcdefghijklmnopqrstuvwxyzABCD-_';
const credentials = (password: string) => ({ username: 'mmkv', password, service: '' });

/** Runs an operation that may sleep between retries, without real waiting. */
async function settle<T>(operation: Promise<T>): Promise<T> {
  const outcome = operation.then(
    value => ({ ok: true as const, value }),
    error => ({ ok: false as const, error: error as unknown }),
  );
  await jest.runAllTimersAsync();
  const result = await outcome;
  if (!result.ok) throw result.error;
  return result.value;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('generateStorageKey', () => {
  const realCrypto = globalThis.crypto;
  afterEach(() => {
    Object.defineProperty(globalThis, 'crypto', { value: realCrypto, configurable: true });
  });

  const withRandomBytes = (fill: (bytes: Uint8Array) => void): void => {
    Object.defineProperty(globalThis, 'crypto', {
      value: {
        getRandomValues: (bytes: Uint8Array) => {
          fill(bytes);
          return bytes;
        },
      },
      configurable: true,
    });
  };

  it('is 32 characters from the base64url alphabet, one byte each', () => {
    withRandomBytes(bytes => bytes.forEach((_, i) => (bytes[i] = i)));

    expect(generateStorageKey()).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef');
    expect(STORAGE_KEY_LENGTH).toBe(32);
  });

  it('maps the top of the byte range without bias or overflow', () => {
    // 255 % 64 = 63, the last symbol; 64 wraps to the first.
    withRandomBytes(bytes => bytes.forEach((_, i) => (bytes[i] = i % 2 === 0 ? 255 : 64)));

    expect(generateStorageKey()).toBe('_A'.repeat(16));
  });

  it('produces a different key on every call from the real source', () => {
    const keys = new Set(Array.from({ length: 50 }, generateStorageKey));

    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  it('refuses to fall back to a predictable source', () => {
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });

    expect(() => generateStorageKey()).toThrow('No secure random source');
  });
});

describe('readStorageKey', () => {
  it('reports absent when the keystore has no entry, without retrying', async () => {
    getGenericPassword.mockResolvedValue(false);

    await expect(settle(readStorageKey())).resolves.toEqual({ kind: 'absent' });
    expect(getGenericPassword).toHaveBeenCalledTimes(1);
    expect(getGenericPassword).toHaveBeenCalledWith({ service: STORAGE_KEY_SERVICE });
  });

  it('returns a well-formed key', async () => {
    getGenericPassword.mockResolvedValue(credentials(VALID_KEY));

    await expect(settle(readStorageKey())).resolves.toEqual({ kind: 'found', key: VALID_KEY });
  });

  it.each([
    ['too short', 'abc'],
    ['too long', `${VALID_KEY}x`],
    ['outside the alphabet', `${VALID_KEY.slice(0, 31)}=`],
    ['empty', ''],
  ])('reports a %s entry as invalid rather than as a key', async (_, password) => {
    getGenericPassword.mockResolvedValue(credentials(password));

    await expect(settle(readStorageKey())).resolves.toEqual({ kind: 'invalid' });
  });

  it('retries a failing keystore and returns the key once it answers', async () => {
    getGenericPassword
      .mockRejectedValueOnce(new Error('Keystore busy'))
      .mockRejectedValueOnce(new Error('Keystore busy'))
      .mockResolvedValue(credentials(VALID_KEY));

    await expect(settle(readStorageKey())).resolves.toEqual({ kind: 'found', key: VALID_KEY });
    expect(getGenericPassword).toHaveBeenCalledTimes(3);
  });

  it('treats a keystore call that never answers as a failure, not a hang', async () => {
    // index.js renders nothing until storage opens: a call that never settles
    // must end in recovery, not a blank screen.
    getGenericPassword.mockReturnValue(new Promise(() => undefined));

    await expect(settle(readStorageKey())).rejects.toBeInstanceOf(SecureStorageUnavailableError);
    expect(getGenericPassword).toHaveBeenCalledTimes(KEYSTORE_RETRY_DELAYS_MS.length + 1);
  });

  it('throws, never reports absent, when every attempt fails', async () => {
    // e.g. iOS before the first unlock: errSecInteractionNotAllowed.
    getGenericPassword.mockRejectedValue(new Error('User interaction is not allowed'));

    await expect(settle(readStorageKey())).rejects.toBeInstanceOf(SecureStorageUnavailableError);
    expect(getGenericPassword).toHaveBeenCalledTimes(KEYSTORE_RETRY_DELAYS_MS.length + 1);
  });
});

describe('writeStorageKey', () => {
  it('stores the key device-only, readable after the first unlock', async () => {
    setGenericPassword.mockResolvedValue(true);
    getGenericPassword.mockResolvedValue(credentials(VALID_KEY));

    await settle(writeStorageKey(VALID_KEY));

    expect(setGenericPassword).toHaveBeenCalledWith('mmkv', VALID_KEY, {
      service: STORAGE_KEY_SERVICE,
      accessible: 'AccessibleAfterFirstUnlockThisDeviceOnly',
    });
  });

  it('fails when the key read back differs from the key written', async () => {
    setGenericPassword.mockResolvedValue(true);
    getGenericPassword.mockResolvedValue(false);

    await expect(settle(writeStorageKey(VALID_KEY))).rejects.toBeInstanceOf(
      SecureStorageUnavailableError,
    );
  });

  it('fails after retrying a keystore that will not write', async () => {
    setGenericPassword.mockRejectedValue(new Error('Keystore unavailable'));

    await expect(settle(writeStorageKey(VALID_KEY))).rejects.toBeInstanceOf(
      SecureStorageUnavailableError,
    );
    expect(setGenericPassword).toHaveBeenCalledTimes(KEYSTORE_RETRY_DELAYS_MS.length + 1);
  });
});

describe('deleteStorageKey', () => {
  it('removes only the storage key service, never the default entry', async () => {
    resetGenericPassword.mockResolvedValue(true);

    await settle(deleteStorageKey());

    expect(resetGenericPassword).toHaveBeenCalledTimes(1);
    expect(resetGenericPassword).toHaveBeenCalledWith({ service: STORAGE_KEY_SERVICE });
  });
});
