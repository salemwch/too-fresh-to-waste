/**
 * Reports how storage opened, once Sentry is up.
 *
 * The bootstrap runs before the app's module graph, Sentry included, so it
 * only records what happened (storageRuntime diagnostics). App calls this
 * right after Sentry starts. Without it a fleet-wide keystore or key failure
 * would show only as a banner on users' screens, and the legacy key could
 * never be retired: removing it needs evidence that no install still has
 * stores to migrate.
 *
 * Never sends key material: `cause` is an error name and message from the
 * keystore or MMKV, neither of which includes the key.
 */

import { Logger } from '@/utils/logger';

import { getStorageDiagnostics, getStorageHealth } from './storageRuntime';

export function reportStorageState(): void {
  const health = getStorageHealth();
  const diagnostics = getStorageDiagnostics();
  if (diagnostics === null) return;

  if (health.status === 'recovery') {
    Logger.error('[Storage] Started in recovery', {
      reason: health.reason,
      cause: diagnostics.cause ?? 'none',
    });
    return;
  }
  if (diagnostics.migrated || diagnostics.legacyPending) {
    Logger.info('[Storage] Build-key stores migrated', {
      migrated: diagnostics.migrated,
      legacyPending: diagnostics.legacyPending,
    });
  }
}
