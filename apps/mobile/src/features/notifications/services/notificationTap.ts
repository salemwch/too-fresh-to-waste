/**
 * The one path a tapped push takes, from every entry point: a background tap,
 * a cold start (`NotificationService`) and the foreground toast (`App.tsx`).
 *
 * When the push names an engine send (`sendId`, an ObjectId), the open is
 * reported first, fire-and-forget: no AbortSignal (the screen change would
 * cancel it), a failure only logged, and nothing awaited, so the screen opens
 * at once whatever the network does. Legacy pushes carry no `sendId` and report
 * nothing. Each call is one tap and sends at most one report; the server keeps
 * the first open only.
 */
import { navigateFromNotification, type NotificationNavData } from '@/navigation/navigationRef';
import { apiClient } from '@/services/apiClient';
import { Logger } from '@/utils/logger';
import { isObjectId } from '@/utils/objectId';

function reportOpen(sendId: string): void {
  const failed = (error: unknown): void => {
    Logger.warn('[notificationTap] Open not reported', {}, error as Error);
  };
  try {
    void apiClient.post(`/notifications/sends/${sendId}/open`).catch(failed);
  } catch (error) {
    failed(error);
  }
}

export function openFromNotification(data: NotificationNavData): void {
  if (isObjectId(data.sendId)) {
    reportOpen(data.sendId);
  }
  navigateFromNotification(data);
}
