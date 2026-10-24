/**
 * Where a toast sits: bottom-centre on mobile (DESIGN.md §13.10), set once on
 * the `<Toast>` root (`ToastHost`, utils/toast), never per call.
 *
 * Above the floating tab bar, which is absolutely positioned and would cover a
 * toast at the screen edge; screens without the bar keep the same height, so a
 * toast never jumps between tabs and a pushed screen. When the keyboard is
 * open it sits on the keyboard instead: under edge-to-edge Android leaves the
 * window full height behind the keyboard, and the toast library only avoids
 * the keyboard on iOS. A pure module, so the arithmetic is tested without
 * mounting anything.
 */

import { spacingTokens } from '@/design-system/tokens/spacing';
import { getFloatingTabBarLayout } from '@/navigation/utils/floatingTabBarLayout';

/** Air between a toast and whatever it sits on. */
const GAP = spacingTokens.base.sm;

/**
 * @param bottomInset `useSafeAreaInsets().bottom`
 * @param keyboardHeight the open keyboard's height (Android only; 0 when closed)
 */
export function toastBottomOffset(bottomInset: number, keyboardHeight: number): number {
  const overBar = getFloatingTabBarLayout({ bottomInset }).containerHeight;
  const keyboard = Number.isFinite(keyboardHeight) && keyboardHeight > 0 ? keyboardHeight : 0;
  return Math.max(overBar, keyboard) + GAP;
}
