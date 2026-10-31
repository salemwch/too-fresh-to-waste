/**
 * A push that arrives while the app is open: an info toast, never an automatic
 * screen change. A tap on it takes the same path as a background or cold-start
 * tap (`openFromNotification`: report the open, then navigate) and hides it.
 */
import Toast from 'react-native-toast-message';

import type { NotificationNavData } from '@/navigation/navigationRef';
import { Logger } from '@/utils/logger';

import { openFromNotification } from './notificationTap';

const VISIBLE_MS = 5000;

export function showForegroundNotification(
  data: NotificationNavData,
  title: string,
  body: string,
): void {
  Toast.show({
    type: 'info',
    text1: title,
    ...(body ? { text2: body } : {}),
    visibilityTime: VISIBLE_MS,
    onPress: () => {
      try {
        openFromNotification(data);
      } catch (error) {
        Logger.error('[notifications] Foreground notification tap failed', {}, error as Error);
      }
      Toast.hide();
    },
  });
}
