/**
 * The install key: one random key per installation, held by the platform
 * keystore, that encrypts every MMKV store.
 *
 * It replaces a build secret shared by every install (see
 * .claude/work/storage-key-per-install.md). This module only reads, writes and
 * generates the key. Whether a missing key may be replaced is decided by
 * ./bootstrap, which knows what is on disk.
 */

// Installs crypto.getRandomValues backed by SecureRandom (Android) and
// SecRandomCopyBytes (iOS). Hermes has none of its own.
import 'react-native-get-random-values';
import * as Keychain from 'react-native-keychain';

/** Separate from the auth-token services, so clearing tokens never touches it. */
export const STORAGE_KEY_SERVICE = 'com.toofreshtowaste.storage-key';
const KEYCHAIN_USERNAME = 'mmkv';

/** AES-256 in MMKV takes a 32-byte key. */
export const STORAGE_KEY_LENGTH = 32;

/**
 * 64 symbols, so `byte % 64` maps every byte value onto it with no bias (256 is
 * a multiple of 64). Six bits per character, 192 bits in all: the key reaches
 * MMKV as the UTF-8 bytes of a JS string, so raw bytes above 0x7F would turn
 * into two bytes each and break the 32-byte length.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const KEY_PATTERN = /^[A-Za-z0-9_-]{32}$/;

/**
 * Waits between attempts when the keystore throws: one try and three retries.
 * "Not found" is an answer and is not retried.
 */
export const KEYSTORE_RETRY_DELAYS_MS: readonly number[] = [100, 300, 900];

/**
 * A keystore call that has not settled by then counts as a failed attempt. The
 * app renders nothing until storage is open, so a call that never returns
 * would otherwise leave a blank screen for good. A normal call takes tens of
 * milliseconds.
 */
const KEYSTORE_ATTEMPT_TIMEOUT_MS = 2000;

/** The keystore threw on every attempt. The key may well exist. */
export class SecureStorageUnavailableError extends Error {
  constructor(
    readonly operation: 'read' | 'write' | 'delete',
    cause: unknown,
  ) {
    super(
      `[StorageKey] Secure storage ${operation} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = 'SecureStorageUnavailableError';
  }
}

export type StoredKey = { kind: 'absent' } | { kind: 'found'; key: string } | { kind: 'invalid' };

function isWellFormedKey(value: string): boolean {
  return KEY_PATTERN.test(value);
}

/**
 * A new key from the platform CSPRNG. Throws rather than falling back to
 * Math.random: a predictable key is worse than no key.
 */
export function generateStorageKey(): string {
  const cryptoApi = (
    globalThis as { crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array } }
  ).crypto;
  if (typeof cryptoApi?.getRandomValues !== 'function') {
    throw new Error('[StorageKey] No secure random source available');
  }
  const bytes = cryptoApi.getRandomValues(new Uint8Array(STORAGE_KEY_LENGTH));
  let key = '';
  for (const byte of bytes) key += ALPHABET[byte % 64];
  return key;
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

function withTimeout<T>(run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`no answer within ${KEYSTORE_ATTEMPT_TIMEOUT_MS} ms`));
    }, KEYSTORE_ATTEMPT_TIMEOUT_MS);
    run().then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function withRetry<T>(
  operation: 'read' | 'write' | 'delete',
  run: () => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= KEYSTORE_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      const result = await withTimeout(run);
      return result;
    } catch (error) {
      lastError = error;
      const wait = KEYSTORE_RETRY_DELAYS_MS[attempt];
      if (wait !== undefined) await sleep(wait);
    }
  }
  throw new SecureStorageUnavailableError(operation, lastError);
}

/**
 * Reads the key. `absent` is a definite answer from the keystore; a thrown
 * error after the retries means "could not tell", and the caller must not
 * treat it as absent.
 */
export async function readStorageKey(): Promise<StoredKey> {
  const credentials = await withRetry('read', () =>
    Keychain.getGenericPassword({ service: STORAGE_KEY_SERVICE }),
  );
  if (credentials === false) return { kind: 'absent' };
  return isWellFormedKey(credentials.password)
    ? { kind: 'found', key: credentials.password }
    : { kind: 'invalid' };
}

/**
 * Stores the key and reads it back. Resolves only when the keystore returns
 * exactly what was written, so no store is ever encrypted under a key that
 * did not persist.
 */
export async function writeStorageKey(key: string): Promise<void> {
  await withRetry('write', async () => {
    await Keychain.setGenericPassword(KEYCHAIN_USERNAME, key, {
      service: STORAGE_KEY_SERVICE,
      // iOS only (react-native-keychain ignores it on Android): readable by a
      // background start once the device has been unlocked after boot, never
      // synced to iCloud or restored onto another device. On Android the same
      // holds through the Keystore, allowBackup="false" and the
      // data-extraction rules, which keep the entry off backups and transfers.
      accessible: Keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  });
  const stored = await readStorageKey();
  if (stored.kind !== 'found' || stored.key !== key) {
    throw new SecureStorageUnavailableError(
      'write',
      new Error('the key read back does not match the key written'),
    );
  }
}

/** Only the user-approved reset calls this. */
export async function deleteStorageKey(): Promise<void> {
  await withRetry('delete', async () => {
    await Keychain.resetGenericPassword({ service: STORAGE_KEY_SERVICE });
  });
}
