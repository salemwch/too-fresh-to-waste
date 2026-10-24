/**
 * What reaches Sentry about how storage opened: a recovery with its reason and
 * cause, a migration while build-key stores are still around, and nothing for
 * a plain healthy start.
 *
 * Each report must be a Sentry event of its own. A Logger call only leaves a
 * breadcrumb, which reaches Sentry with a later event or never, so a device
 * that started in recovery and then threw nothing reported nothing. That is
 * how this first shipped, with a suite that asserted on the Logger.
 */

import * as Sentry from '@sentry/react-native';

import { installStorage } from '../storageRuntime';
import { reportStorageState } from '../storageTelemetry';

import type {
  OpenedStorage,
  RecoveryReason,
  StorageDiagnostics,
  StorageHealth,
} from '../bootstrap';

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

const captureMessage = jest.mocked(Sentry.captureMessage);

// Every reason, checked by the compiler: a reason added later fails to build
// here until it is placed.
const REASONS = {
  'secure-storage-unavailable': true,
  'key-missing': true,
  'key-invalid': true,
  'key-mismatch': true,
  'migration-failed': true,
  'store-open-failed': true,
} satisfies Record<RecoveryReason, true>;
const ALL_REASONS = Object.keys(REASONS) as RecoveryReason[];

const READY: StorageHealth = { status: 'ready' };

function install(health: StorageHealth, diagnostics: StorageDiagnostics): void {
  const { memoryStores } = jest.requireActual<typeof import('@/test-utils/storageFixtures')>(
    '@/test-utils/storageFixtures',
  );
  const opened: OpenedStorage = { health, stores: memoryStores(), diagnostics };
  installStorage(opened);
}

beforeEach(() => {
  captureMessage.mockClear();
});

describe('reportStorageState', () => {
  it.each(ALL_REASONS)(
    'sends a recovery start (%s) as an error event, one issue per reason',
    reason => {
      install(
        { status: 'recovery', reason },
        { migrated: false, legacyPending: false, cause: 'SecureStorageUnavailableError: boom' },
      );

      reportStorageState();

      expect(captureMessage).toHaveBeenCalledTimes(1);
      expect(captureMessage).toHaveBeenCalledWith('[Storage] Started in recovery', {
        level: 'error',
        tags: { storage_recovery_reason: reason },
        fingerprint: ['storage-recovery', reason],
        extra: { cause: 'SecureStorageUnavailableError: boom' },
      });
    },
  );

  it('sends "none" as the cause when the open recorded none', () => {
    install(
      { status: 'recovery', reason: 'key-missing' },
      { migrated: false, legacyPending: false },
    );

    reportStorageState();

    expect(captureMessage).toHaveBeenCalledWith(
      '[Storage] Started in recovery',
      expect.objectContaining({ extra: { cause: 'none' } }),
    );
  });

  it('sends a completed migration as an info event', () => {
    install(READY, { migrated: true, legacyPending: false });

    reportStorageState();

    expect(captureMessage).toHaveBeenCalledTimes(1);
    expect(captureMessage).toHaveBeenCalledWith('[Storage] Build-key stores migrated', {
      level: 'info',
      tags: { storage_migrated: 'true', storage_legacy_pending: 'false' },
    });
  });

  it('sends build-key files still waiting for a later launch', () => {
    install(READY, { migrated: false, legacyPending: true });

    reportStorageState();

    expect(captureMessage).toHaveBeenCalledWith('[Storage] Build-key stores migrated', {
      level: 'info',
      tags: { storage_migrated: 'false', storage_legacy_pending: 'true' },
    });
  });

  it('sends nothing for a healthy start with nothing migrated', () => {
    install(READY, { migrated: false, legacyPending: false });

    reportStorageState();

    expect(captureMessage).not.toHaveBeenCalled();
  });
});
