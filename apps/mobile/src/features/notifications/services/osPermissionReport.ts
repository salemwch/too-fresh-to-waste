import { Logger } from '@/utils/logger';

/**
 * Tell the server the phone's notification permission when it changed since
 * the last report (NotificationService.reportOsPermissionIfChanged). Never
 * throws: a failed report is retried at the next resume.
 *
 * NotificationService is required here, at the first report, not at import:
 * it brings Firebase messaging, which App and the sheet keep off their first
 * render. A `require`, as App does, rather than `import()`: Jest runs the
 * lazy require (and its mocks), not a native dynamic import.
 */
export async function reportOsPermissionIfChanged(): Promise<void> {
  try {
    const { notificationService } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy, see above
      require('@/services/NotificationService') as typeof import('@/services/NotificationService');
    await notificationService.reportOsPermissionIfChanged();
  } catch (error) {
    Logger.warn('[notifications] Permission report failed', {}, error as Error);
  }
}
