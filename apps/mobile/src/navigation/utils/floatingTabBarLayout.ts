/**
 * Geometry for the floating tab bar - a white capsule floating above the
 * bottom safe-area inset (DESIGN.md §19-E38).
 *
 * WHY THIS IS A SEPARATE PURE MODULE
 * ----------------------------------
 * The bar is absolutely positioned, so it reserves no layout space. Every
 * scroll container inside a tab stack pads itself by `containerHeight` through
 * `useFloatingTabBarInset`, and the bar draws itself from the same numbers. If
 * the two disagree, a list's last row ends up stuck under the bar - which
 * renders perfectly and is wrong anyway. Extracted, the arithmetic is
 * verifiable without mounting a navigator. Same pattern as `tabBarHeight.ts`
 * and `canRenderNavigator.ts`.
 *
 * The capsule takes the owner-approved HTML concept's values (68 high, 14 from
 * each edge, 6 inside), which are not on the token scale and are recorded as
 * the exception in DESIGN.md §19-E38. The lift and the shadow room are `sm`.
 * The veil overhang is carried over from the previous bar.
 */

import { spacingTokens } from '@/design-system/tokens/spacing';

/** Capsule height, from the approved concept (§19-E38). */
export const TAB_BAR_HEIGHT = 68;

/** Gap between the capsule and each screen edge, from the concept. */
export const TAB_BAR_SIDE_GAP = 14;

/** Gap between the capsule and the bottom safe-area inset. */
export const TAB_BAR_LIFT = spacingTokens.base.sm;

/** Clear space over the capsule, so its shadow is never cut by the bar bounds. */
export const TAB_BAR_TOP_PAD = spacingTokens.base.sm;

/** Inner padding between the capsule edge and the active-tab pill. */
export const TAB_BAR_INNER_PAD = 6;

/** The active pill: its corner radius, and how far it sits inside its tab. */
export const TAB_PILL_RADIUS = 18;
export const TAB_PILL_INSET = 2;

/**
 * How far the veil reaches ABOVE the bar, so the fade has already begun by the
 * time it meets the bar's top edge rather than switching on there.
 */
export const TAB_BAR_SCRIM_OVERHANG = 20;

export interface FloatingTabBarLayoutInput {
  /** `useSafeAreaInsets().bottom`. */
  bottomInset: number;
}

export interface FloatingTabBarLayout {
  /** Distance from the screen bottom to the capsule's bottom edge. */
  barBottom: number;
  /**
   * Height the bar occupies over the content, from the top of its shadow room
   * down to the screen edge.
   *
   * The bar is absolutely positioned, so this is not reserved layout space -
   * screens run full height and their content passes underneath. Each scroll
   * container inside a tab stack pads itself by this much via
   * `useFloatingTabBarInset`, or its last row can never be scrolled clear.
   */
  containerHeight: number;
}

/** A negative or non-finite inset means the platform gave nothing usable. */
const safeInset = (bottomInset: number): number =>
  Number.isFinite(bottomInset) && bottomInset > 0 ? bottomInset : 0;

export const getFloatingTabBarLayout = ({
  bottomInset,
}: FloatingTabBarLayoutInput): FloatingTabBarLayout => {
  const barBottom = TAB_BAR_LIFT + safeInset(bottomInset);
  return {
    barBottom,
    containerHeight: TAB_BAR_TOP_PAD + TAB_BAR_HEIGHT + barBottom,
  };
};

/*
 * `visualTabIndex` once lived here: it mapped a route index to the circle the
 * old scalloped bar should light up, reversing under `I18nManager.isRTL`. It
 * was deleted on 2026-09-16 and must not come back. Native layout and JS
 * `isRTL` disagree depending on how the app was restarted, so anything that
 * mirrors an index by hand drifts. The active pill is rendered INSIDE the
 * focused tab instead - read the comment on `useActivePillSlide` in
 * `FloatingTabBar.tsx`.
 */
