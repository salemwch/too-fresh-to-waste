/**
 * Production-Safe Alert Utility
 *
 * Drop-in replacement for React Native's Alert.alert() that automatically
 * adapts to the environment:
 * - Development: Shows native Alert dialogs (for debugging)
 * - Staging: Shows native Alert dialogs (for testing)
 * - Production: Shows non-intrusive Toast notifications for a message; a
 *   question (a button with an action) is always a native dialog
 *
 * Benefits:
 * - Consistent API across all environments
 * - Never blocks production users with alerts
 * - Maintains debugging capability in dev/staging
 * - Centralized alert/notification logic
 *
 * Usage:
 * ```typescript
 * // Replace this:
 * import { Alert } from 'react-native';
 * Alert.alert('Title', 'Message');
 *
 * // With this:
 * import { showAlert } from '@/utils/alert';
 * showAlert('Title', 'Message');
 * ```
 *
 * @see https://reactnative.dev/docs/alert
 * @see apps/mobile/src/utils/toast.tsx
 */

import { Alert } from 'react-native';

import { environment } from '@/config/environment';
import { Logger } from '@/utils/logger';
import { showErrorToast, showSuccessToast, showInfoToast } from '@/utils/toast';

// ============================================================================
// Types
// ============================================================================

/**
 * Alert button configuration
 * Matches React Native Alert.AlertButton interface
 */
interface AlertButton {
  text?: string;
  onPress?: () => void | Promise<void>;
  style?: 'default' | 'cancel' | 'destructive';
}

/**
 * Alert type for determining Toast style in production
 */
type AlertType = 'success' | 'error' | 'info' | 'warning';

/**
 * Alert options for customizing behavior
 */
interface AlertOptions {
  /** Alert type (determines Toast style in production) */
  type?: AlertType;

  /** Whether alert is cancelable (Android only, ignored in production) */
  cancelable?: boolean;

  /** Callback when alert is dismissed (Android only, ignored in production) */
  onDismiss?: () => void;
}

const invokeAlertAction = (
  action: (() => void | Promise<void>) | undefined,
  context: string,
): (() => void) | undefined => {
  if (!action) {
    return undefined;
  }

  return () => {
    try {
      void Promise.resolve(action()).catch((error: unknown) => {
        Logger.error(`[Alert] Error executing ${context}`, {}, error as Error);
      });
    } catch (error) {
      Logger.error(`[Alert] Error executing ${context}`, {}, error as Error);
    }
  };
};

// ============================================================================
// Main Alert Function
// ============================================================================

/**
 * Show alert with environment-aware behavior
 *
 * @param title - Alert title
 * @param message - Alert message (optional)
 * @param buttons - Alert buttons (optional, max 3 for Alert.alert)
 * @param options - Additional options
 *
 * @example
 * ```typescript
 * // Simple alert
 * showAlert('Success', 'Your profile was updated');
 *
 * // Alert with type (affects Toast color in production)
 * showAlert('Error', 'Failed to save', undefined, { type: 'error' });
 *
 * // A question: a native dialog in every build; nothing runs without a tap
 * showAlert('Confirm', 'Delete this item?', [
 *   { text: 'Cancel', style: 'cancel' },
 *   { text: 'Delete', style: 'destructive', onPress: handleDelete }
 * ]);
 * ```
 */
export function showAlert(
  title: string,
  message?: string,
  buttons?: AlertButton[],
  options?: AlertOptions,
): void {
  const { type = 'info', cancelable, onDismiss } = options ?? {};

  // A question (a button with an action) is a native dialog in every build:
  // it waits for the tap. Development and staging show every alert natively.
  const asks = buttons?.some(btn => btn.onPress !== undefined) ?? false;
  if (asks || !environment.isProduction) {
    const alertButtons = buttons?.map(btn => ({
      text: btn.text ?? 'OK',
      onPress: invokeAlertAction(btn.onPress, 'button callback'),
      style: btn.style,
    })) ?? [{ text: 'OK', style: 'default' as const }];

    Logger.debug('[Alert] Showing native alert', { title, message, type });

    Alert.alert(title, message, alertButtons, {
      cancelable: cancelable ?? true,
      onDismiss,
    });

    return;
  }

  // PRODUCTION, a message without actions: a non-intrusive toast. Nothing runs
  // later: a toast is not an answer.

  Logger.info('[Alert] Showing production toast', { title, message, type });

  // Combine title and message for Toast
  const toastMessage = title;
  const toastDescription = message;

  // Show Toast based on type
  switch (type) {
    case 'success':
      showSuccessToast(toastMessage, toastDescription);
      break;

    case 'error':
      showErrorToast(toastMessage, toastDescription);
      break;

    case 'warning':
      // Use error style for warnings (no separate warning style)
      showErrorToast(toastMessage, toastDescription);
      break;

    case 'info':
    default:
      showInfoToast(toastMessage, toastDescription);
      break;
  }
}

// ============================================================================
// Convenience Functions
// ============================================================================

/**
 * Show success alert
 *
 * @example
 * ```typescript
 * showSuccessAlert('Profile Updated', 'Your changes have been saved');
 * ```
 */
export function showSuccessAlert(title: string, message?: string): void {
  showAlert(title, message, undefined, { type: 'success' });
}

/**
 * Show error alert
 *
 * @example
 * ```typescript
 * showErrorAlert('Failed to Save', 'Please try again later');
 * ```
 */
export function showErrorAlert(title: string, message?: string): void {
  showAlert(title, message, undefined, { type: 'error' });
}
