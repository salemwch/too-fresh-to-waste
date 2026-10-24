/**
 * How long a toast stays, per DESIGN.md §13.10: "Success auto-dismisses at
 * 4s. Errors do not auto-dismiss."
 *
 * A leaf module, so a hook or service that shows a toast does not load the
 * toast renderers (icons, i18n) to get these.
 *
 * Not applied everywhere yet: `showErrorToast` (utils/toast) still hides after
 * 4 s and `showSuccessToast` defaults to 3 s; their callers (ErrorHandler,
 * alert and most screens) predate this, and moving them changes every toast
 * the app shows, so it is left for its own decision. DESIGN.md gives no rule
 * for a warning or an info toast, so none is set here.
 */

import Toast from 'react-native-toast-message';

/** A success toast's time on screen, in ms. */
export const SUCCESS_TOAST_MS = 4000;

/**
 * Spread into `Toast.show` for an error: it stays until the user closes it, by
 * a tap (the toast's accessibility hint already says a tap dismisses it,
 * utils/toast) or a swipe, or until another toast replaces it.
 */
export const ERROR_TOAST_STAYS = {
  autoHide: false,
  onPress: (): void => {
    Toast.hide();
  },
} as const;
