/**
 * Where a toast sits (DESIGN.md §13.10: bottom-centre on mobile). Above the
 * floating tab bar, which is absolutely positioned and would otherwise cover
 * it, and above an open keyboard on Android, where edge-to-edge leaves the
 * window full height under the keyboard and the toast library avoids the
 * keyboard on iOS only.
 */
import { spacingTokens } from '@/design-system/tokens/spacing';
import { getFloatingTabBarLayout } from '@/navigation/utils/floatingTabBarLayout';

import { toastBottomOffset } from '../toastPlacement';

const GAP = spacingTokens.base.sm;

describe('toastBottomOffset', () => {
  it.each([0, 34])('clears the floating tab bar with a %i px bottom inset', inset => {
    const bar = getFloatingTabBarLayout({ bottomInset: inset }).containerHeight;
    expect(toastBottomOffset(inset, 0)).toBe(bar + GAP);
  });

  it('sits above an open keyboard instead of the tab bar', () => {
    expect(toastBottomOffset(34, 300)).toBe(300 + GAP);
  });

  it.each([Number.NaN, -1, Number.POSITIVE_INFINITY])(
    'treats a keyboard height of %p as closed',
    height => {
      expect(toastBottomOffset(0, height)).toBe(
        getFloatingTabBarLayout({ bottomInset: 0 }).containerHeight + GAP,
      );
    },
  );

  it('never lands under the tab bar when the keyboard is shorter than the bar', () => {
    const bar = getFloatingTabBarLayout({ bottomInset: 34 }).containerHeight;
    expect(toastBottomOffset(34, 20)).toBe(bar + GAP);
  });
});
