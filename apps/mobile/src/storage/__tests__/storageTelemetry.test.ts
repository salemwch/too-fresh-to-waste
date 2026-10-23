/**
 * What reaches Sentry about how storage opened: a recovery with its reason and
 * cause, a migration while build-key stores are still around, and nothing for
 * a plain healthy start.
 */

import { installStorage } from '../storageRuntime';
import { reportStorageState } from '../storageTelemetry';

import type { OpenedStorage, StorageDiagnostics, StorageHealth } from '../bootstrap';

const mockError = jest.fn();
const mockInfo = jest.fn();
jest.mock('@/utils/logger', () => ({
  Logger: {
    error: (...args: unknown[]) => mockError(...args),
    info: (...args: unknown[]) => mockInfo(...args),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

function install(health: StorageHealth, diagnostics: StorageDiagnostics): void {
  const { memoryStores } = jest.requireActual<typeof import('@/test-utils/storageFixtures')>(
    '@/test-utils/storageFixtures',
  );
  const opened: OpenedStorage = { health, stores: memoryStores(), diagnostics };
  installStorage(opened);
}

beforeEach(() => {
  mockError.mockClear();
  mockInfo.mockClear();
});

describe('reportStorageState', () => {
  it('reports a recovery start with its reason and cause', () => {
    install(
      { status: 'recovery', reason: 'secure-storage-unavailable' },
      { migrated: false, legacyPending: false, cause: 'SecureStorageUnavailableError: boom' },
    );

    reportStorageState();

    expect(mockError).toHaveBeenCalledWith('[Storage] Started in recovery', {
      reason: 'secure-storage-unavailable',
      cause: 'SecureStorageUnavailableError: boom',
    });
  });

  it('reports a migration, and build-key files left for a later launch', () => {
    install({ status: 'ready' }, { migrated: true, legacyPending: true });

    reportStorageState();

    expect(mockInfo).toHaveBeenCalledWith('[Storage] Build-key stores migrated', {
      migrated: true,
      legacyPending: true,
    });
    expect(mockError).not.toHaveBeenCalled();
  });

  it('says nothing for a healthy start with nothing migrated', () => {
    install({ status: 'ready' }, { migrated: false, legacyPending: false });

    reportStorageState();

    expect(mockError).not.toHaveBeenCalled();
    expect(mockInfo).not.toHaveBeenCalled();
  });
});
