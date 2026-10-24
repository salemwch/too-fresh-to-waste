/**
 * The runtime itself, without the jest.setup mock that installs stores for
 * every other suite: a read before index.js opens storage is a wiring error.
 */

jest.unmock('@/storage/storageRuntime');

describe('storageRuntime before index.js installs the stores', () => {
  it('throws on a store read instead of creating a store under no key', () => {
    jest.isolateModules(() => {
      const runtime = jest.requireActual<typeof import('../storageRuntime')>('../storageRuntime');

      expect(() => runtime.getStores()).toThrow('read before index.js opened storage');
      expect(runtime.isStorageDurable()).toBe(false);
      expect(runtime.getStorageDiagnostics()).toBeNull();
    });
  });

  it('keeps the stores and records the new diagnostics when only the health changes', () => {
    jest.isolateModules(() => {
      const runtime = jest.requireActual<typeof import('../storageRuntime')>('../storageRuntime');
      const { openedStorage, recoveryHealth } = jest.requireActual<
        typeof import('@/test-utils/storageFixtures')
      >('@/test-utils/storageFixtures');
      const opened = openedStorage(recoveryHealth('key-missing'));
      runtime.installStorage(opened);

      runtime.updateStorageHealth(recoveryHealth('secure-storage-unavailable'), {
        migrated: false,
        legacyPending: false,
        cause: 'SecureStorageUnavailableError: read failed',
      });

      expect(runtime.getStores()).toBe(opened.stores);
      expect(runtime.getStorageDiagnostics()?.cause).toContain('read failed');
    });
  });
});
