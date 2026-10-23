/**
 * Builds the result of a storage open for tests that install stores directly
 * (storageRuntime) instead of running the bootstrap.
 */

import { createMemoryStore } from '@/storage/keyValueStore';
import { installStorage } from '@/storage/storageRuntime';

import type { AppStores, OpenedStorage, RecoveryReason, StorageHealth } from '@/storage/bootstrap';
import type { KeyValueStore } from '@/storage/keyValueStore';

export const READY_HEALTH: StorageHealth = { status: 'ready' };

export const recoveryHealth = (reason: RecoveryReason): StorageHealth => ({
  status: 'recovery',
  reason,
});

export function memoryStores(
  overrides: Partial<Record<keyof AppStores, KeyValueStore>> = {},
): AppStores {
  return {
    app: overrides.app ?? createMemoryStore(),
    cache: overrides.cache ?? createMemoryStore(),
    redux: overrides.redux ?? createMemoryStore(),
  };
}

export function openedStorage(
  health: StorageHealth,
  stores: AppStores = memoryStores(),
): OpenedStorage {
  return { health, stores, diagnostics: { migrated: false, legacyPending: false } };
}

/** Installs stores as index.js would after an open, and returns them. */
export function installTestStorage(
  health: StorageHealth,
  stores: AppStores = memoryStores(),
): AppStores {
  installStorage(openedStorage(health, stores));
  return stores;
}
