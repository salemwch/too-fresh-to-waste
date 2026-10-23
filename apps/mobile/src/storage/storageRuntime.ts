/**
 * Holds the stores ./bootstrap opened for this process, and their health.
 *
 * index.js installs them before it loads the app's module graph, so every
 * module-level read (i18n's stored language, redux-persist, the query
 * persister) finds them in place. A read before that is a wiring error and
 * throws, rather than quietly creating a store under no key.
 */

import { useSyncExternalStore } from 'react';

import type { AppStores, OpenedStorage, StorageDiagnostics, StorageHealth } from './bootstrap';

let opened: OpenedStorage | null = null;
const listeners = new Set<() => void>();

export function installStorage(next: OpenedStorage): void {
  opened = next;
  for (const listener of listeners) listener();
}

/** Keeps the stores the app is running on and changes only the reported health. */
export function updateStorageHealth(health: StorageHealth, diagnostics: StorageDiagnostics): void {
  if (opened === null) return;
  installStorage({ ...opened, health, diagnostics });
}

export function getStores(): AppStores {
  if (opened === null) {
    throw new Error('[Storage] A store was read before index.js opened storage');
  }
  return opened.stores;
}

const READY: StorageHealth = { status: 'ready' };

export function getStorageHealth(): StorageHealth {
  return opened?.health ?? READY;
}

/** Why the last open ended where it did, for telemetry. */
export function getStorageDiagnostics(): StorageDiagnostics | null {
  return opened?.diagnostics ?? null;
}

/** True when writes reach the encrypted files and survive a restart. */
export function isStorageDurable(): boolean {
  return opened?.health.status === 'ready';
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Called after every install (a reopen from recovery) and health change; the
 * offline queue sends what waited while storage was locked.
 */
export const subscribeStorage = subscribe;

export function useStorageHealth(): StorageHealth {
  return useSyncExternalStore(subscribe, getStorageHealth);
}
