/**
 * Floating tab bar - a white capsule above the bottom inset, icons only, and a
 * cream pill that slides to the active tab (DESIGN.md §19-E38).
 *
 * WHY THIS IS NOT `tabBarStyle`
 * -----------------------------
 * react-navigation's own bar is an edge-to-edge strip that reserves layout
 * space. This one floats over the content with a cream veil fading the content
 * out beneath it, which `tabBarStyle` cannot express. Hence a custom `tabBar`.
 *
 * WHY THE BAR IS ABSOLUTELY POSITIONED
 * ------------------------------------
 * So content runs underneath and dissolves into the veil instead of stopping at
 * a hard edge. Every scroll container inside a tab stack pays for it with the
 * bottom inset from `useFloatingTabBarInset`, which reads the same geometry
 * (`floatingTabBarLayout.ts`) this bar draws from.
 *
 * WHAT CARRIES THE ACTIVE STATE
 * -----------------------------
 * The filled glyph and the teal ink. The cream pill is only 1.10:1 against the
 * white capsule, so it is a softener, not the signal - each of the other two
 * alone identifies the tab.
 *
 * ICON-ONLY, BY OWNER DECISION
 * ----------------------------
 * DESIGN.md §13.7 asks for a label under every tab; the owner chose icons only
 * (§19-E38). Each tab still carries its name as `accessibilityLabel`, so a
 * screen reader announces it.
 */

import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';

import { Icon } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { colorTokens } from '@/design-system/tokens/colors';
import { motionTokens } from '@/design-system/tokens/motion';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { VotingLiveDot } from '@/features/voting/components/VotingLiveDot';
import { useIsKeyboardShown } from '@/hooks/useIsKeyboardShown';
import { useReducedMotion } from '@/hooks/useReducedMotion';

import {
  TAB_BAR_HEIGHT,
  TAB_BAR_INNER_PAD,
  TAB_BAR_SCRIM_OVERHANG,
  TAB_BAR_SIDE_GAP,
  TAB_BAR_TOP_PAD,
  TAB_PILL_INSET,
  TAB_PILL_RADIUS,
  getFloatingTabBarLayout,
} from '../utils/floatingTabBarLayout';

import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';

// ============================================================================
// Palette and sizes
// ============================================================================

const COLORS = {
  /** Capsule. Pure white, not `surface`, so it reads cleanly on the cream ground. */
  capsule: colorTokens.base.neutral[0],
} as const;

/** Tab glyph size. 26 now the icon stands alone (22 in the HTML concept, 24 in the labelled build). */
const ICON_SIZE = 26;

/** `motion.easing.standard` - cubic-bezier(0.4, 0, 0.2, 1). */
const SLIDE_EASING = Easing.bezier(0.4, 0, 0.2, 1);

/**
 * THE FADE. The veil opacity at the BAR TOP EDGE, as a fraction. Everything else
 * is a straight line through it: transparent at the veil top, this value at the
 * bar top, continuing at the same rate until fully opaque.
 *
 * Do not add gradient stops to "smooth" this. A gradient is linear between
 * stops, so every stop is a change of slope, and the eye reads a change in rate
 * as an edge. One straight ramp is the only shape with no visible seam.
 */
const FADE_AT_BAR_TOP = 0.39;

/**
 * The veil has to be the SAME colour as the ground it fades into, or the fade
 * lands on a slightly different cream and the mismatch reads as a tint. Taken
 * from the theme rather than written as a literal so the two cannot drift.
 */
const hexToRgb = (hex: string): string => {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map(ch => ch + ch)
          .join('')
      : clean;
  const channel = (at: number): number => Number.parseInt(full.slice(at, at + 2), 16);
  const [r, g, b] = [channel(0), channel(2), channel(4)];
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    // Unparseable theme value: fall back to fully transparent rather than to a
    // guessed colour, so a wrong veil colour can never be painted over content.
    return '0, 0, 0';
  }
  return `${r}, ${g}, ${b}`;
};

/**
 * The tabs this navigator declares.
 *
 * Spelled out rather than derived. `TabParamList extends Record<string, object
 * | undefined>`, so `keyof TabParamList` widens to `string` and
 * `Record<keyof TabParamList, ...>` enforces nothing at all. The literal tuple is
 * what actually makes a missing icon a compile error.
 */
const TAB_ROUTES = ['Home', 'Search', 'Favorites', 'Orders', 'Profile'] as const;
type TabRouteName = (typeof TAB_ROUTES)[number];

/**
 * `satisfies`, not an annotation: it checks every route has an icon while
 * keeping the literal keys, so `ICONS.Home` stays a real property rather than
 * an index-signature lookup.
 */
const ICONS = {
  Home: { focused: 'home', unfocused: 'home-outline' },
  Search: { focused: 'search', unfocused: 'search-outline' },
  Favorites: { focused: 'heart', unfocused: 'heart-outline' },
  Orders: { focused: 'receipt', unfocused: 'receipt-outline' },
  Profile: { focused: 'person', unfocused: 'person-outline' },
} as const satisfies Record<TabRouteName, { focused: string; unfocused: string }>;

/**
 * `route.name` is typed `string` by react-navigation, so the lookup can miss
 * at the type level even though the Record above is total - every route this
 * navigator declares is a key, so the fallback is unreachable by construction.
 *
 * It returns the Home glyphs rather than a neutral placeholder glyph, and that
 * is deliberate: the shipped Ionicons.ttf is a SUBSET generated from the names
 * referenced in src/, so naming a glyph here that no reachable code uses would
 * add it to the APK to serve a branch that never runs.
 *
 * Note the scanner is deliberately over-inclusive - it treats ANY quoted word
 * as a possible icon name, comments included - so do not quote a glyph name in
 * prose here either. Guarded by __tests__/iconFontSubset.test.ts.
 */
const isTabRoute = (name: string): name is TabRouteName =>
  (TAB_ROUTES as readonly string[]).includes(name);

const iconName = (routeName: string, focused: boolean): string => {
  const pair = isTabRoute(routeName) ? ICONS[routeName] : ICONS.Home;
  return focused ? pair.focused : pair.unfocused;
};

// ============================================================================
// Active pill slide
// ============================================================================

/**
 * Slides the pill from the previously focused tab to the new one.
 *
 * THE PILL NEVER MOVES BY INDEX. It is a child of the focused tab, so wherever
 * the layout engine puts that tab, the pill is there - in LTR and RTL alike.
 * An earlier version of the previous bar positioned its disc from an index
 * mirrored by `I18nManager.isRTL`, and native layout and JS `isRTL` turned out
 * to disagree depending on how the app had been restarted: the disc landed on
 * the wrong tab in Arabic. (The full account is in commit 8c6658f4.)
 *
 * The slide only adds a transient offset on top of that: on a focus change the
 * pill starts displaced by `previousX - currentX` and eases to 0. Both x values
 * are the tabs' laid-out positions as `onLayout` reports them - physical
 * coordinates, the same space `translateX` moves in - so the offset is right in
 * either direction without consulting `isRTL`. And whatever goes wrong with a
 * measurement, the animation still ends at 0, i.e. inside the focused tab.
 *
 * `canSlide` is false while the bar is hidden (keyboard up): there is no pill
 * on screen to move, so a focus change then simply lands.
 */
const useActivePillSlide = (
  focusedIndex: number,
  canSlide: boolean,
): { offset: Animated.Value; onTabLayout: (index: number, event: LayoutChangeEvent) => void } => {
  const tabX = useRef<number[]>([]);
  const previousIndex = useRef(focusedIndex);
  /** Offset the next slide starts from, set before paint; null = no slide. */
  const pendingFrom = useRef<number | null>(null);
  /**
   * The slide in flight, if any. The native driver does not report its value
   * back to JS, so a slide interrupted by another tap is located by replaying
   * the same easing curve against the clock.
   */
  const inFlight = useRef<{ from: number; startedAt: number } | null>(null);

  /*
   * One value PER FOCUS, not one for the bar. Each focus change mounts a new
   * pill in a different tab and unmounts the old one; sharing a value between
   * them meant starting a native-driver animation while it was still bound to
   * the unmounted view ("Unable to find node on an unmounted component").
   * `focusedIndex` is the only input that should mint a new one.
   */
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const offset = useMemo(() => new Animated.Value(0), [focusedIndex]);

  const onTabLayout = useCallback((index: number, event: LayoutChangeEvent) => {
    tabX.current[index] = event.nativeEvent.layout.x;
  }, []);

  // Before paint: displace the new pill onto where the old one is drawn right
  // now, so it never flashes in its resting place first.
  useLayoutEffect(() => {
    const previousX = tabX.current[previousIndex.current];
    const to = tabX.current[focusedIndex];
    previousIndex.current = focusedIndex;

    // A tap mid-slide: the old pill is still displaced from its own tab.
    const flight = inFlight.current;
    inFlight.current = null;
    const progress = flight
      ? Math.min(1, (Date.now() - flight.startedAt) / motionTokens.duration.normal)
      : 1;
    const carried = flight ? flight.from * (1 - SLIDE_EASING(progress)) : 0;

    const from = previousX === undefined ? undefined : previousX + carried;
    const slides = canSlide && from !== undefined && to !== undefined && from !== to;
    pendingFrom.current = slides ? from - to : null;
    offset.setValue(pendingFrom.current ?? 0);
  }, [focusedIndex, canSlide, offset]);

  // After mount: the new pill's view now exists for the native driver to bind.
  // (When the bar is hidden there is no pill, but then canSlide was false and
  // pendingFrom is null, so nothing starts.)
  useEffect(() => {
    const from = pendingFrom.current;
    if (from === null) return undefined;
    pendingFrom.current = null;

    const flight = { from, startedAt: Date.now() };
    inFlight.current = flight;
    const slide = Animated.timing(offset, {
      toValue: 0,
      duration: motionTokens.duration.normal,
      easing: SLIDE_EASING,
      useNativeDriver: true,
    });
    slide.start(({ finished }) => {
      if (finished && inFlight.current === flight) inFlight.current = null;
    });
    return () => slide.stop();
  }, [offset]);

  return { offset, onTabLayout };
};

// ============================================================================
// Component
// ============================================================================

const FloatingTabBarComponent = ({
  state,
  descriptors,
  navigation,
  insets,
}: BottomTabBarProps): React.ReactElement | null => {
  const theme = useTheme();
  const { t } = useTranslation();
  const isKeyboardShown = useIsKeyboardShown();
  const reduceMotion = useReducedMotion();
  const { offset, onTabLayout } = useActivePillSlide(
    state.index,
    !reduceMotion && !isKeyboardShown,
  );

  const { barBottom, containerHeight } = getFloatingTabBarLayout({ bottomInset: insets.bottom });

  /*
   * Solved in PIXELS from the bar, then converted to a fraction. The veil grows
   * with the safe-area inset, so a fixed fraction would mean a different fade
   * per device.
   */
  const veilHeight = containerHeight + TAB_BAR_SCRIM_OVERHANG;
  const scrimSolidAt = Math.min(1, TAB_BAR_SCRIM_OVERHANG / FADE_AT_BAR_TOP / veilHeight);

  /*
   * Memoised: a fresh array each render re-uploads the gradient every frame.
   * Computed above the keyboard early-return because hooks cannot be
   * conditional.
   */
  const scrimColors = useMemo(() => {
    const rgb = hexToRgb(theme.colors.background);
    // Two distinct values and nothing between them: one straight ramp. The
    // third entry repeats the second so the veil stays solid to the screen
    // edge - it is not a stop in the ramp, both sides of it are identical.
    return [`rgba(${rgb}, 0)`, `rgba(${rgb}, 1)`, `rgba(${rgb}, 1)`];
  }, [theme.colors.background]);

  const handlePress = useCallback(
    (routeKey: string, routeName: string, isFocused: boolean) => {
      /*
       * `canPreventDefault` is required, not optional. The Profile tab attaches
       * a `tabPress` listener that calls `preventDefault()` to pop its stack to
       * the top instead of navigating. A custom bar that simply calls
       * `navigate()` would silently break that.
       */
      const event = navigation.emit({
        type: 'tabPress',
        target: routeKey,
        canPreventDefault: true,
      });

      if (!isFocused && !event.defaultPrevented) {
        navigation.navigate(routeName);
      }
    },
    [navigation],
  );

  const handleLongPress = useCallback(
    (routeKey: string) => {
      navigation.emit({ type: 'tabLongPress', target: routeKey });
    },
    [navigation],
  );

  if (isKeyboardShown) {
    return null;
  }

  return (
    <View
      style={[styles.container, { height: containerHeight, paddingBottom: barBottom }]}
      testID='floating-tab-bar'
    >
      {/*
       * Covers the WHOLE bar and a strip above it; the bar has no background of
       * its own outside the capsule. Content passing underneath dissolves as it
       * approaches the capsule. The veil itself never intercepts a tap; the
       * container below it does, across the capsule and its gaps, because
       * whatever is under the solid part of the veil cannot be seen and must
       * not be tappable through it.
       */}
      <LinearGradient
        colors={scrimColors}
        locations={[0, scrimSolidAt, 1]}
        style={[styles.scrim, { top: -TAB_BAR_SCRIM_OVERHANG, height: veilHeight }]}
        pointerEvents='none'
      />

      {/*
       * Rounded view with a shadow and NO `overflow: 'hidden'` - rule 11 in
       * `.claude/rules/mobile.md`: the two together render a rectangular shadow
       * on Android. Nothing here needs clipping.
       */}
      <View
        style={[styles.capsule, theme.shadows.component.navigation.tabBar]}
        testID='floating-tab-bar-capsule'
      >
        {state.routes.map((route, index) => {
          const isFocused = state.index === index;

          /*
           * Optional-chained rather than defaulted to `{ options: {} }`: that
           * fallback widens the type to `{}` and loses `title` entirely.
           */
          const label = descriptors[route.key]?.options.title ?? route.name;
          const ink = isFocused ? theme.colors.primary : theme.colors.onSurfaceVariant;

          return (
            <Pressable
              key={route.key}
              onPress={() => handlePress(route.key, route.name, isFocused)}
              onLongPress={() => handleLongPress(route.key)}
              onLayout={event => onTabLayout(index, event)}
              /*
               * The focused tab drops below its siblings, so its pill slides
               * UNDER the other tabs' icons rather than over them.
               */
              style={[styles.tab, isFocused ? styles.tabFocused : styles.tabResting]}
              accessibilityRole='tab'
              accessibilityState={{ selected: isFocused }}
              accessibilityLabel={label}
              accessibilityHint={t('tabs.a11ySwitchHint', { tab: label })}
              testID={`tab-${route.name}`}
            >
              {isFocused && (
                <Animated.View
                  style={[
                    styles.activePill,
                    { backgroundColor: theme.colors.background },
                    { transform: [{ translateX: offset }] },
                  ]}
                  pointerEvents='none'
                  testID='floating-tab-bar-active-pill'
                />
              )}
              <View style={styles.iconWrapper}>
                <Icon
                  name={iconName(route.name, isFocused)}
                  family='Ionicons'
                  size={ICON_SIZE}
                  color={ink}
                />
                {route.name === 'Profile' && <VotingLiveDot />}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
};

FloatingTabBarComponent.displayName = 'FloatingTabBar';

export const FloatingTabBar = memo(FloatingTabBarComponent);

// ============================================================================
// Styles
// ============================================================================

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: TAB_BAR_TOP_PAD,
    justifyContent: 'flex-start',
    overflow: 'visible',
  },
  scrim: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  /**
   * `marginHorizontal`, symmetric, so it needs no mirroring. `flexDirection:
   * 'row'` is mirrored by the layout engine under RTL, which is the only
   * direction handling this bar has.
   */
  capsule: {
    height: TAB_BAR_HEIGHT,
    marginHorizontal: TAB_BAR_SIDE_GAP,
    padding: TAB_BAR_INNER_PAD,
    flexDirection: 'row',
    borderRadius: spacingTokens.radius['3xl'],
    backgroundColor: COLORS.capsule,
  },
  /** One tab: touch target, pill box and content in a single element. */
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: TAB_PILL_RADIUS,
  },
  tabFocused: {
    zIndex: 0,
  },
  tabResting: {
    zIndex: 1,
  },
  /**
   * The cream pill under the focused tab. Absolutely fills its OWN tab, so at
   * rest it cannot be anywhere except under that tab. No `elevation`, no
   * `overflow: 'hidden'` (rule 11).
   */
  activePill: {
    ...StyleSheet.absoluteFill,
    // Symmetric, so it needs no mirroring under RTL.
    marginHorizontal: TAB_PILL_INSET,
    borderRadius: TAB_PILL_RADIUS,
  },
  /** Anchor for VotingLiveDot, which positions itself absolutely. */
  iconWrapper: {
    position: 'relative',
  },
});
