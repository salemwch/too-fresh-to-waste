/**
 * Every scroll container inside a tab stack pads itself by `containerHeight`
 * (via `useFloatingTabBarInset`), and the bar draws itself from the same
 * numbers. If the two disagree a list's last row sits under the bar for good.
 *
 * These tests pin the geometry to the approved concept and the tokens it uses
 * (DESIGN.md §19-E38), and the arithmetic the inset depends on. That the rendered bar matches this
 * geometry is asserted in `FloatingTabBar.rtl.test.tsx`.
 */

import { spacingTokens } from '@/design-system/tokens/spacing';

import {
  TAB_BAR_HEIGHT,
  TAB_BAR_INNER_PAD,
  TAB_BAR_LIFT,
  TAB_BAR_SIDE_GAP,
  TAB_BAR_TOP_PAD,
  TAB_PILL_INSET,
  TAB_PILL_RADIUS,
  getFloatingTabBarLayout,
} from '../floatingTabBarLayout';

const layout = (bottomInset = 0) => getFloatingTabBarLayout({ bottomInset });

describe('the capsule matches the approved concept', () => {
  // The concept's own values, recorded as the exception in DESIGN.md §19-E38.
  it.each([
    ['height', TAB_BAR_HEIGHT, 68],
    ['side gap', TAB_BAR_SIDE_GAP, 14],
    ['inner padding', TAB_BAR_INNER_PAD, 6],
    ['pill radius', TAB_PILL_RADIUS, 18],
    ['pill inset', TAB_PILL_INSET, 2],
  ])('has the concept %s (%i)', (_label, actual, px) => {
    expect(actual).toBe(px);
  });

  it.each([
    ['lift above the inset', TAB_BAR_LIFT],
    ['shadow room above', TAB_BAR_TOP_PAD],
  ])('takes its %s from the sm token', (_label, actual) => {
    expect(actual).toBe(spacingTokens.base.sm);
  });

  it('leaves each tab at least the 44dp minimum touch height', () => {
    expect(TAB_BAR_HEIGHT - TAB_BAR_INNER_PAD * 2).toBeGreaterThanOrEqual(44);
  });
});

describe('height over the content', () => {
  it('is the shadow room, the capsule and the lift with no inset', () => {
    expect(layout(0).containerHeight).toBe(TAB_BAR_TOP_PAD + TAB_BAR_HEIGHT + TAB_BAR_LIFT);
    expect(layout(0).containerHeight).toBe(84);
  });

  it('grows by exactly the safe-area inset', () => {
    expect(layout(34).containerHeight - layout(0).containerHeight).toBe(34);
  });

  it('lifts the capsule off the inset rather than sitting on it', () => {
    expect(layout(0).barBottom).toBe(TAB_BAR_LIFT);
    expect(layout(48).barBottom).toBe(TAB_BAR_LIFT + 48);
  });

  it('reserves room for every part of the bar', () => {
    // containerHeight is what screens pad by; it must cover the capsule's
    // bottom offset as well as the capsule, or the last row hides behind it.
    const { containerHeight, barBottom } = layout(24);
    expect(containerHeight).toBe(TAB_BAR_TOP_PAD + TAB_BAR_HEIGHT + barBottom);
  });
});

describe('a bad inset cannot shrink the bar', () => {
  it.each([
    ['negative', -20],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('ignores a %s bottom inset', (_label, inset) => {
    expect(layout(inset as number)).toEqual(layout(0));
  });
});
