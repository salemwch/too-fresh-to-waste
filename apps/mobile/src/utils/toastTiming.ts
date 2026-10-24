/**
 * How long a toast stays, per DESIGN.md §13.10: "Success auto-dismisses at
 * 4s. Errors do not auto-dismiss."
 *
 * A leaf module, so a hook or service that shows a toast does not load the
 * toast renderers (icons, i18n) to get these.
 *
 * Applied everywhere since 2026-10-24: `showErrorToast` / `showSuccessToast`
 * (utils/toast) use these, and `toastPolicy.test.ts` fails on any
 * `Toast.show` that does not. DESIGN.md gives no rule for a warning or an info
 * toast, so none is set here; each keeps the time it had.
 */

import Toast from 'react-native-toast-message';

/** A success toast's time on screen, in ms. */
export const SUCCESS_TOAST_MS = 4000;

/**
 * Spread into `Toast.show` for an error: it stays until the user closes it, by
 * its close button, a tap on the toast (its accessibility hint says so) or a
 * swipe, or until another toast replaces it.
 */
export const ERROR_TOAST_STAYS = {
  autoHide: false,
  onPress: (): void => {
    Toast.hide();
  },
} as const;
