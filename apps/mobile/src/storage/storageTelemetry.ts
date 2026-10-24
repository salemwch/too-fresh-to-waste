/**
 * Reports how storage opened, once Sentry is up.
 *
 * The bootstrap runs before the app's module graph, Sentry included, so it
 * only records what happened (storageRuntime diagnostics). App calls this
 * right after Sentry starts, and recovery calls it again after a reopen that
 * opened storage. Without it a fleet-wide keystore or key failure would show
 * only as a banner on users' screens, and the legacy key could never be
 * retired: removing it needs evidence that no install still has stores to
 * migrate.
 *
 * Each report is a Sentry event of its own. A Logger call only leaves a
 * breadcrumb, which reaches Sentry with a later event or never: a device that
 * started in recovery and then threw nothing would report nothing.
 *
 * Never sends key material: `cause` is an error name and message from the
 * keystore or MMKV, neither of which includes the key.
 */

import * as Sentry from '@sentry/react-native';

import { Logger } from '@/utils/logger';

import { getStorageDiagnostics, getStorageHealth } from './storageRuntime';

export function reportStorageState(): void {
  const health = getStorageHealth();
  const diagnostics = getStorageDiagnostics();
  if (diagnostics === null) return;

  if (health.status === 'recovery') {
    const cause = diagnostics.cause ?? 'none';
    Logger.error('[Storage] Started in recovery', { reason: health.reason, cause });
    Sentry.captureMessage('[Storage] Started in recovery', {
      level: 'error',
      tags: { storage_recovery_reason: health.reason },
      // One issue per reason, so a key-missing spike is not buried under
      // keystore timeouts.
      fingerprint: ['storage-recovery', health.reason],
      extra: { cause },
    });
    return;
  }
  if (diagnostics.migrated || diagnostics.legacyPending) {
    const { migrated, legacyPending } = diagnostics;
    Logger.info('[Storage] Build-key stores migrated', { migrated, legacyPending });
    Sentry.captureMessage('[Storage] Build-key stores migrated', {
      level: 'info',
      tags: { storage_migrated: String(migrated), storage_legacy_pending: String(legacyPending) },
    });
  }
}
