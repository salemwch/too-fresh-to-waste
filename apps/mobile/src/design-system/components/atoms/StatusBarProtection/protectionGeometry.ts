/**
 * Status-bar protection: the pure decisions (DESIGN.md §19-E48).
 *
 * Under edge-to-edge the status bar is transparent, so a screen with no header
 * scrolls its content under the clock, wifi and battery icons. Android's answer
 * is "system bar protection": a band over the bar's inset painted with the
 * pane's own background, so the icons always sit on a known ground
 * (https://developer.android.com/develop/ui/views/layout/edge-to-edge, "System
 * bar protection"). Where a hero sits under the bar, the band stays clear over
 * the hero and becomes opaque as the content arrives.
 *
 * Geometry, in scroll-content coordinates:
 *
 * - `contentTop`: where the content that needs protecting begins (for a hero
 *   screen, the top of the sheet that rises over the hero; 0 for a screen with
 *   no hero).
 * - `barHeight`: the status bar's inset (`useSafeAreaInsets().top`).
 *
 * The content reaches the bar's lower edge at offset `contentTop - barHeight`:
 * that is the threshold. The band is fully opaque there and the icons switch to
 * the content's contrast there. Below it the band fades in over one bar height,
 * so it is already solid when the first line of content slides under the icons.
 *
 * Everything here is a function of numbers, so the whole range (rest, just
 * before, at, after, overscroll, a changed height) is tested without rendering.
 */

/**
 * Status-bar icon style, in react-native-screens' wording: it names the
 * *icons*, not the ground. `'dark'` = dark icons for a light ground, `'light'`
 * = light icons for a dark one.
 */
export type StatusBarIconStyle = 'light' | 'dark';

/** The two grounds the band can sit over. */
export type ProtectionSide = 'hero' | 'content';

export interface ProtectionGeometry {
  /** Scroll offset (content coordinates) where the protected content begins. */
  readonly contentTop: number;
  /** The status bar's inset height. */
  readonly barHeight: number;
}

export interface ProtectionIconStyles {
  /** Icons while the hero is still under the bar. */
  readonly hero: StatusBarIconStyle;
  /** Icons once the content has reached the bar (the band is opaque). */
  readonly content: StatusBarIconStyle;
}

/** The input/output ranges for `Animated.Value.interpolate`, clamped. */
export interface ProtectionInterpolation {
  readonly inputRange: [number, number];
  readonly outputRange: [number, number];
  readonly extrapolate: 'clamp';
}

/** A non-finite or negative measure counts as 0: the safe default is "protected". */
const measure = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * The scroll offset at which the content reaches the bar. 0 means the content
 * is under the bar from the start (no hero), so the band is always opaque.
 */
export const protectionThreshold = ({ contentTop, barHeight }: ProtectionGeometry): number =>
  Math.max(0, measure(contentTop) - measure(barHeight));

/**
 * How the band's opacity follows the scroll offset, or `null` when it is opaque
 * at every offset (nothing but content ever sits under the bar).
 *
 * The fade runs over one bar height ending at the threshold. With no bar height
 * (no inset reported) it still spans one point, so the range stays strictly
 * increasing - `interpolate` needs that - and the result is still a step at the
 * threshold.
 */
export const protectionInterpolation = (
  geometry: ProtectionGeometry,
): ProtectionInterpolation | null => {
  const threshold = protectionThreshold(geometry);
  if (threshold === 0) return null;
  const fadeStart = Math.max(0, threshold - Math.max(measure(geometry.barHeight), 1));
  return { inputRange: [fadeStart, threshold], outputRange: [0, 1], extrapolate: 'clamp' };
};

/**
 * The band's opacity at a scroll offset: the same curve the native driver runs
 * from `protectionInterpolation`, computed in JS so it can be asserted.
 * Negative offsets (iOS overscroll) and a non-finite offset read as the rest
 * position.
 */
export const protectionOpacityAt = (offset: number, geometry: ProtectionGeometry): number => {
  const range = protectionInterpolation(geometry);
  if (range === null) return 1;
  const [from, to] = range.inputRange;
  const y = Number.isFinite(offset) ? offset : 0;
  if (y <= from) return 0;
  if (y >= to) return 1;
  return (y - from) / (to - from);
};

/** Which ground is under the icons at a scroll offset. */
export const protectionSideAt = (offset: number, geometry: ProtectionGeometry): ProtectionSide => {
  const threshold = protectionThreshold(geometry);
  // No hero: content is under the bar at every offset, overscroll included.
  if (threshold === 0) return 'content';
  const y = Number.isFinite(offset) ? offset : 0;
  return y >= threshold ? 'content' : 'hero';
};

/** The icon style a scroll offset calls for. */
export const protectionIconStyleAt = (
  offset: number,
  geometry: ProtectionGeometry,
  icons: ProtectionIconStyles,
): StatusBarIconStyle => icons[protectionSideAt(offset, geometry)];

/**
 * The icons that read on a ground of the given colour scheme: dark icons on a
 * light ground, light icons on a dark one. The single source for "icons by
 * theme" (`navigation/headerConfig.ts` takes it from here).
 */
export const iconStyleForGround = (scheme: 'light' | 'dark'): StatusBarIconStyle =>
  scheme === 'dark' ? 'light' : 'dark';
