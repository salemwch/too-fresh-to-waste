/**
 * The bootstrap's native seam, with react-native-mmkv mocked at the module
 * boundary: the options each store opens with, and that an id this process
 * opened is never passed to deleteMMKV (doing that crashed the app on a
 * device: the JS handle and its AppState listener outlive the instance).
 */

const mockFiles = new Map<string, { key: string | null; entries: Map<string, string> }>();
const mockCreateMMKV = jest.fn();
const mockDeleteMMKV = jest.fn((id: string) => mockFiles.delete(id));

jest.mock('react-native-mmkv', () => ({
  createMMKV: (config: { id: string; encryptionKey?: string }) => {
    mockCreateMMKV(config);
    let file = mockFiles.get(config.id);
    if (!file) {
      file = { key: config.encryptionKey ?? null, entries: new Map() };
      mockFiles.set(config.id, file);
    }
    const current = file;
    const fits = (): boolean => current.key === (config.encryptionKey ?? null);
    const { createMemoryStore } =
      jest.requireActual<typeof import('../keyValueStore')>('../keyValueStore');
    const store = createMemoryStore();
    for (const [k, v] of current.entries) store.set(k, v);
    return {
      ...store,
      getAllKeys: () => (fits() ? store.getAllKeys() : []),
      getString: (k: string) => (fits() ? store.getString(k) : undefined),
      set: (k: string, v: string) => {
        store.set(k, v);
        current.entries.set(k, v);
      },
      clearAll: () => {
        store.clearAll();
        current.entries.clear();
      },
      contains: (k: string) => store.contains(k),
      importAllFrom: (other: {
        getAllKeys(): string[];
        getString(k: string): string | undefined;
      }) => {
        for (const k of other.getAllKeys()) {
          const v = other.getString(k);
          if (v !== undefined) {
            store.set(k, v);
            current.entries.set(k, v);
          }
        }
        return other.getAllKeys().length;
      },
      get byteSize() {
        return current.entries.size;
      },
    };
  },
  existsMMKV: (id: string) => mockFiles.has(id),
  deleteMMKV: (id: string) => mockDeleteMMKV(id),
}));

jest.mock('../storageKey', () => ({
  ...jest.requireActual('../storageKey'),
  readStorageKey: async () => ({ kind: 'found', key: 'K'.repeat(32) }),
}));
jest.mock('../encryptionKey', () => ({ legacyEncryptionKey: () => 'legacy-build-key' }));

const { openStorage, STORE_IDS, LEGACY_STORE_IDS } =
  jest.requireActual<typeof import('../bootstrap')>('../bootstrap');

beforeEach(() => {
  mockFiles.clear();
  mockCreateMMKV.mockClear();
  mockDeleteMMKV.mockClear();
});

const configFor = (id: string) =>
  mockCreateMMKV.mock.calls.map(([config]) => config).find(config => config.id === id);

describe('native storage seam', () => {
  it('opens the v2 stores with the install key under AES-256', async () => {
    await openStorage();

    expect(configFor(STORE_IDS.app)).toEqual({
      id: STORE_IDS.app,
      encryptionKey: 'K'.repeat(32),
      encryptionType: 'AES-256',
      recoveryStrategy: 'recover-on-error',
    });
    expect(configFor(STORE_IDS.redux)).toMatchObject({ recoveryStrategy: 'recover-on-error' });
    expect(configFor(STORE_IDS.cache)).toMatchObject({
      encryptionType: 'AES-256',
      recoveryStrategy: 'discard-on-error',
    });
  });

  it('reads a build-key store read-only under AES-128, and never deletes it in that process', async () => {
    mockFiles.set(LEGACY_STORE_IDS.app, {
      key: 'legacy-build-key',
      entries: new Map([['app-language', 'fr']]),
    });

    const opened = await openStorage();

    expect(opened.health).toEqual({ status: 'ready' });
    expect(configFor(LEGACY_STORE_IDS.app)).toEqual({
      id: LEGACY_STORE_IDS.app,
      encryptionKey: 'legacy-build-key',
      encryptionType: 'AES-128',
      recoveryStrategy: 'recover-on-error',
      readOnly: true,
    });
    expect(mockDeleteMMKV).not.toHaveBeenCalledWith(LEGACY_STORE_IDS.app);
    expect(opened.diagnostics.legacyPending).toBe(true);
  });
});
