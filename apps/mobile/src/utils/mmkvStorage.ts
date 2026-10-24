/**
 * MMKV Storage Adapter for Redux Persist
 *
 * MMKV is a fast, encrypted key-value store built on top of mmap.
 * 10-100x faster than AsyncStorage, synchronous API.
 *
 * Use Case: UI state cache ONLY (not authoritative for auth tokens)
 * Authoritative auth data stored in Keychain/Keystore (SecureStorage)
 *
 * The store is opened by storage/bootstrap with the install key before the
 * app's modules load. There is deliberately no AsyncStorage fallback: the
 * persisted slices hold the user profile and home coordinates, and AsyncStorage
 * is plaintext. When the encrypted store cannot be used, storage is in recovery
 * and this adapter writes to an in-memory store for the session instead.
 */

import { reduxStorage } from '@/storage/mmkv';
import { isStorageDurable } from '@/storage/storageRuntime';

import { Logger } from './logger';

import type { Storage } from 'redux-persist';

/** True when persisted state reaches the encrypted file and survives a restart. */
export const isMMKVAvailable = (): boolean => isStorageDurable();

/** The redux-persist store, for the few callers that read it directly. */
export const mmkv = reduxStorage;

/**
 * Redux Persist storage adapter
 * Wraps MMKV's synchronous API with async interface for redux-persist
 */
export const mmkvStorage: Storage = {
  setItem: async (key: string, value: string): Promise<void> => {
    try {
      reduxStorage.set(key, value);
      Logger.debug('[Storage:MMKV] Set item', { key, size: value.length });
    } catch (error) {
      Logger.error('[Storage:MMKV] Failed to set item', { key }, error as Error);
      throw error;
    }
  },

  getItem: async (key: string): Promise<string | null> => {
    try {
      const value = reduxStorage.getString(key);
      Logger.debug('[Storage:MMKV] Get item', { key, found: value !== undefined });
      return value ?? null;
    } catch (error) {
      Logger.error('[Storage:MMKV] Failed to get item', { key }, error as Error);
      throw error;
    }
  },

  removeItem: async (key: string): Promise<void> => {
    try {
      reduxStorage.remove(key);
      Logger.debug('[Storage:MMKV] Remove item', { key });
    } catch (error) {
      Logger.error('[Storage:MMKV] Failed to remove item', { key }, error as Error);
      throw error;
    }
  },
};
