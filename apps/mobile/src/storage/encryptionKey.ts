/**
 * The LEGACY storage key: the `STORAGE_ENCRYPTION_KEY` build secret.
 *
 * Every install used to encrypt its MMKV stores with this one key, which ships
 * inside the APK. Stores are now encrypted with a random key per install (see
 * ./storageKey and ./bootstrap). The build secret is kept for one job only:
 * opening the pre-v2 stores of an install that has not migrated yet, once.
 *
 * It must stay in release builds until no un-migrated installs remain. A build
 * without it does not crash and never falls back to plaintext: an un-migrated
 * install enters recovery (`migration-failed`) with its old files kept.
 */

import ReactNativeConfig from 'react-native-config';

const PLACEHOLDER_PREFIX = 'REPLACE_WITH';
const PLACEHOLDER_VALUES = new Set(['', 'default-key']);

/** The build secret, or `undefined` when it is missing or a placeholder. */
export function legacyEncryptionKey(): string | undefined {
  const key = ReactNativeConfig['STORAGE_ENCRYPTION_KEY'];
  const isValid =
    key !== undefined && !PLACEHOLDER_VALUES.has(key) && !key.startsWith(PLACEHOLDER_PREFIX);
  return isValid ? key : undefined;
}
