/**
 * The slice of the MMKV instance API the app uses. An MMKV instance satisfies
 * it, and so does the in-memory store the app runs on while storage is in
 * recovery (see ./bootstrap).
 */
export interface KeyValueStore {
  set(key: string, value: string | number | boolean): void;
  getString(key: string): string | undefined;
  getNumber(key: string): number | undefined;
  getBoolean(key: string): boolean | undefined;
  remove(key: string): boolean | void;
  contains(key: string): boolean;
  getAllKeys(): string[];
  clearAll(): void;
}

/** Lives for one process. Nothing written here survives a restart. */
export function createMemoryStore(): KeyValueStore {
  const values = new Map<string, string | number | boolean>();
  const read = <T extends string | number | boolean>(key: string, type: string): T | undefined => {
    const value = values.get(key);
    return typeof value === type ? (value as T) : undefined;
  };
  return {
    set: (key, value) => {
      values.set(key, value);
    },
    getString: key => read<string>(key, 'string'),
    getNumber: key => read<number>(key, 'number'),
    getBoolean: key => read<boolean>(key, 'boolean'),
    remove: key => values.delete(key),
    contains: key => values.has(key),
    getAllKeys: () => Array.from(values.keys()),
    clearAll: () => values.clear(),
  };
}

/**
 * Every v2 store carries this entry, written under the install key. MMKV opens
 * a file under any key and never checks it, so the marker is the key check:
 * under the wrong key it does not read back (measured on a device: 0 keys,
 * byteSize unchanged). Its value says how far the store got:
 *
 *   v2-pending - the key fits; the copy from a build-key store is not finished.
 *   v2-ready   - complete: a new store, or a finished copy.
 *
 * See ./bootstrap.
 */
export const STORE_MARKER_KEY = '__tftw.store';
export const STORE_MARKER_PENDING = 'v2-pending';
export const STORE_MARKER_READY = 'v2-ready';
