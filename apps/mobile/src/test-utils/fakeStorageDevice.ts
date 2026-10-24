/**
 * A model of the device for the bootstrap tests: MMKV files on disk, the
 * keystore, plaintext AsyncStorage, one app process at a time, and a crash
 * that can land after any write.
 *
 * It models what MMKV 2.4 / react-native-mmkv 4.3.2 were measured doing on a
 * device (BlueStacks, 2026-10-23), because the bootstrap's safety rests on it:
 * - A file is written under one cipher: a key and its type (AES-256 or
 *   AES-128), or none. Opened any other way it reads as empty (0 keys, no
 *   marker), nothing is written back, and `byteSize`, from the header, still
 *   reports the data.
 * - A write through such a handle re-encrypts the file under the handle's
 *   cipher. `clearAll` then leaves a valid empty file; any other write loses
 *   the old data, which `destroyedFiles()` reports.
 * - An id opens once per process: opening it again returns the first handle,
 *   whatever cipher was asked for.
 * - Deleting an id this process opened frees the instance under a live JS
 *   handle and crashes the app later; `deletedWhileOpen` records it.
 * - Read-only handles refuse writes.
 * - A crash freezes the disk: once `crashAfterWrites` writes have landed, every
 *   later write (file, keystore, AsyncStorage) is dropped, as if the process
 *   had died. `relaunch()` starts the next process.
 *
 * What it does not model: a torn write inside a single MMKV operation. MMKV
 * guards those with its own CRC, and the durable stores open with
 * `recover-on-error`.
 */

import type { OpenOptions, StorageDeps, StoreHandle } from '@/storage/bootstrap';
import type { StoredKey } from '@/storage/storageKey';

type Value = string | number | boolean;
type Cipher = { key: string; type: 'AES-256' | 'AES-128' } | null;

interface FakeFile {
  cipher: Cipher;
  data: Map<string, Value>;
  destroyed: boolean;
}

const sameCipher = (a: Cipher, b: Cipher): boolean =>
  a === null || b === null ? a === b : a.key === b.key && a.type === b.type;

const unavailable = (operation: 'read' | 'write' | 'delete', message: string): Error => {
  const { SecureStorageUnavailableError } = jest.requireActual('@/storage/storageKey');
  return new SecureStorageUnavailableError(operation, new Error(message)) as Error;
};

export class FakeDevice {
  readonly files = new Map<string, FakeFile>();
  keystore: { kind: 'empty' } | { kind: 'value'; value: string } = { kind: 'empty' };
  asyncStorage = new Map<string, string>();

  /** Thrown by the keystore on the next N reads (then it answers). */
  failReads = 0;
  /** Thrown by the keystore on every read. */
  keystoreDown = false;
  /** The keystore accepts writes but keeps nothing (a lost write). */
  dropKeystoreWrites = false;
  /** The platform has no CSPRNG (the native module is missing). */
  randomUnavailable = false;
  /** AsyncStorage throws on every call. */
  asyncStorageDown = false;
  /** importAllFrom drops this entry, as an incomplete copy would. */
  importDrops: string | null = null;
  /** Writes allowed before the simulated crash; Infinity means no crash. */
  crashAfterWrites = Infinity;
  writes = 0;
  generatedKeys: string[] = [];
  legacyKey: string | undefined = 'legacy-build-key';
  /** Thrown by open() for these ids. */
  readonly unopenable = new Set<string>();
  /** Ids deleted while this process held a handle to them. Must stay empty. */
  readonly deletedWhileOpen: string[] = [];

  private nextKey = 0;
  /** The current process's handles, by id. */
  private handles = new Map<string, StoreHandle>();

  /** True while the process is still alive; counts the write when it is. */
  private land(): boolean {
    if (this.writes >= this.crashAfterWrites) return false;
    this.writes += 1;
    return true;
  }

  /** The next app process: the disk and keystore stay, open handles do not. */
  relaunch(): void {
    this.crashAfterWrites = Infinity;
    this.writes = 0;
    this.handles = new Map();
  }

  /** Creates a file directly, as an earlier app version would have. */
  seed(id: string, cipher: Cipher, entries: Record<string, Value>): void {
    this.files.set(id, { cipher, data: new Map(Object.entries(entries)), destroyed: false });
  }

  read(id: string): Record<string, Value> | undefined {
    const file = this.files.get(id);
    return file ? Object.fromEntries(file.data) : undefined;
  }

  keyOf(id: string): string | null | undefined {
    const file = this.files.get(id);
    return file === undefined ? undefined : (file.cipher?.key ?? null);
  }

  destroyedFiles(): string[] {
    return [...this.files].filter(([, f]) => f.destroyed).map(([id]) => id);
  }

  private handle(id: string, cipher: Cipher, readOnly: boolean): StoreHandle {
    const file = (): FakeFile | undefined => this.files.get(id);
    const fits = (): boolean => {
      const f = file();
      return f !== undefined && sameCipher(f.cipher, cipher);
    };
    const write = (clearing: boolean, apply: (data: Map<string, Value>) => void): void => {
      if (readOnly) throw new Error(`${id} is read-only`);
      if (!this.land()) return;
      let f = file();
      if (f === undefined) {
        f = { cipher, data: new Map(), destroyed: false };
        this.files.set(id, f);
      }
      if (!sameCipher(f.cipher, cipher)) {
        if (!clearing && f.data.size > 0) f.destroyed = true;
        f.cipher = cipher;
        f.data.clear();
      }
      apply(f.data);
    };
    const get = (k: string): Value | undefined => (fits() ? file()?.data.get(k) : undefined);
    return {
      set: (k, v) => write(false, data => data.set(k, v)),
      getString: k => {
        const v = get(k);
        return typeof v === 'string' ? v : undefined;
      },
      getNumber: k => {
        const v = get(k);
        return typeof v === 'number' ? v : undefined;
      },
      getBoolean: k => {
        const v = get(k);
        return typeof v === 'boolean' ? v : undefined;
      },
      remove: k => {
        let removed = false;
        write(false, data => {
          removed = data.delete(k);
        });
        return removed;
      },
      contains: k => fits() && (file()?.data.has(k) ?? false),
      get byteSize() {
        const f = file();
        return f === undefined || f.data.size === 0 ? 0 : JSON.stringify([...f.data]).length;
      },
      getAllKeys: () => (fits() ? [...(file()?.data.keys() ?? [])] : []),
      clearAll: () => write(true, data => data.clear()),
      importAllFrom: other => {
        const entries = other
          .getAllKeys()
          .filter(k => k !== this.importDrops)
          .map(k => {
            const value =
              other.getString(k) ??
              other.getNumber(k) ??
              (other.getBoolean(k) as Value | undefined);
            return [k, value] as const;
          });
        write(false, data => {
          for (const [k, v] of entries) if (v !== undefined) data.set(k, v);
        });
        return entries.length;
      },
    };
  }

  deps(): StorageDeps {
    return {
      exists: id => this.files.has(id),
      open: (id: string, { encryption, readOnly }: OpenOptions) => {
        if (this.unopenable.has(id)) throw new Error(`cannot open ${id}`);
        const cached = this.handles.get(id);
        if (cached) return cached;
        if (!this.files.has(id) && !readOnly && this.land()) {
          // Creating the file is a write too.
          this.files.set(id, { cipher: encryption, data: new Map(), destroyed: false });
        }
        const handle = this.handle(id, encryption, readOnly);
        this.handles.set(id, handle);
        return handle;
      },
      remove: id => {
        if (this.handles.has(id)) this.deletedWhileOpen.push(id);
        if (!this.land()) return false;
        return this.files.delete(id);
      },
      wasOpened: id => this.handles.has(id),
      readKey: async (): Promise<StoredKey> => {
        if (this.keystoreDown || this.failReads > 0) {
          this.failReads = Math.max(0, this.failReads - 1);
          throw unavailable('read', 'keystore unavailable');
        }
        if (this.keystore.kind === 'empty') return { kind: 'absent' };
        return /^[A-Za-z0-9_-]{32}$/.test(this.keystore.value)
          ? { kind: 'found', key: this.keystore.value }
          : { kind: 'invalid' };
      },
      writeKey: async (key: string): Promise<void> => {
        if (this.land() && !this.dropKeystoreWrites) this.keystore = { kind: 'value', value: key };
        const stored = this.keystore.kind === 'value' ? this.keystore.value : undefined;
        if (stored !== key) throw unavailable('write', 'read-back mismatch');
      },
      deleteKey: async (): Promise<void> => {
        if (this.keystoreDown) throw unavailable('delete', 'keystore unavailable');
        if (this.land()) this.keystore = { kind: 'empty' };
      },
      generateKey: () => {
        if (this.randomUnavailable)
          throw new Error('[StorageKey] No secure random source available');
        this.nextKey += 1;
        const key = `k${String(this.nextKey).padStart(31, '0')}`;
        this.generatedKeys.push(key);
        return key;
      },
      legacyKey: () => this.legacyKey,
      readPlaintextRedux: async () => {
        if (this.asyncStorageDown) throw new Error('AsyncStorage unavailable');
        return this.asyncStorage.get('persist:root') ?? null;
      },
      removePlaintextRedux: async () => {
        if (this.asyncStorageDown) throw new Error('AsyncStorage unavailable');
        if (this.land()) this.asyncStorage.delete('persist:root');
      },
    };
  }
}
