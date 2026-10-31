/**
 * Scroll-driven status-bar protection for a headerless screen with a hero
 * (DESIGN.md §19-E48).
 *
 * Returns the scroll handlers to spread on an `Animated.ScrollView` and the
 * opacity to hand to `<StatusBarProtection>`. The opacity runs on the native
 * driver, so a scroll frame re-renders nothing. The icon style is decided in
 * the scroll listener and written through the screen's own
 * `navigation.setOptions({ statusBarStyle })` - react-native-screens applies it
 * per screen, it outlives a push and a pop, and it wins over the global
 * `<ThemedStatusBar>` - only when the side of the threshold changes: once per
 * crossing, never per frame.
 *
 * The icons are written once on mount as well, so the hook does not depend on
 * the screen's static option agreeing with it.
 */

import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Animated } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  protectionIconStyleAt,
  protectionInterpolation,
  type ProtectionGeometry,
  type ProtectionIconStyles,
  type StatusBarIconStyle,
} from './protectionGeometry';

import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';

/** The one navigation call the hook makes. A native-stack `navigation` fits. */
export interface StatusBarStyleSetter {
  setOptions: (options: { statusBarStyle: StatusBarIconStyle }) => void;
}

export interface UseStatusBarProtectionOptions {
  /** Where the protected content begins, in scroll-content coordinates. */
  readonly contentTop: number;
  /** Icons over the hero, and over the opaque band once content is under the bar. */
  readonly icons: ProtectionIconStyles;
  readonly navigation: StatusBarStyleSetter;
}

export interface StatusBarProtectionScroll {
  /** Spread on the `Animated.ScrollView`. */
  readonly scrollHandlers: {
    readonly onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    readonly scrollEventThrottle: number;
  };
  /** The band's opacity: a native-driven interpolation, or 1 when always opaque. */
  readonly opacity: Animated.AnimatedInterpolation<number> | number;
}

/** One event per frame at 60 Hz; the listener only compares two strings. */
const SCROLL_EVENT_THROTTLE = 16;

export const useStatusBarProtection = ({
  contentTop,
  icons,
  navigation,
}: UseStatusBarProtectionOptions): StatusBarProtectionScroll => {
  const { top: barHeight } = useSafeAreaInsets();
  const scrollY = useRef(new Animated.Value(0)).current;
  const geometry = useMemo<ProtectionGeometry>(
    () => ({ contentTop, barHeight }),
    [contentTop, barHeight],
  );
  const { hero, content } = icons;

  /*
   * What the scroll listener reads. The event handler is created once (a new
   * Animated.event per render would re-attach it natively), so it reads the
   * current geometry, icons and navigation through this ref, synced after each
   * render that changes them.
   */
  const live = useRef({
    geometry,
    icons: { hero, content } as ProtectionIconStyles,
    navigation,
    offset: 0,
    applied: null as StatusBarIconStyle | null,
  });

  const apply = useRef((offset: number) => {
    const state = live.current;
    state.offset = offset;
    const style = protectionIconStyleAt(offset, state.geometry, state.icons);
    if (style === state.applied) return;
    state.applied = style;
    state.navigation.setOptions({ statusBarStyle: style });
  }).current;

  useLayoutEffect(() => {
    live.current.geometry = geometry;
    live.current.icons = { hero, content };
    live.current.navigation = navigation;
  }, [geometry, hero, content, navigation]);

  // On mount, and again when a height or an icon choice changes: the last
  // offset may now sit on the other side of the threshold.
  useEffect(() => {
    apply(live.current.offset);
  }, [apply, geometry, hero, content]);

  const onScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
        useNativeDriver: true,
        listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
          apply(event.nativeEvent.contentOffset.y);
        },
      }),
    [apply, scrollY],
  );

  const opacity = useMemo(() => {
    const range = protectionInterpolation(geometry);
    return range === null ? 1 : scrollY.interpolate(range);
  }, [geometry, scrollY]);

  return useMemo(
    () => ({ scrollHandlers: { onScroll, scrollEventThrottle: SCROLL_EVENT_THROTTLE }, opacity }),
    [onScroll, opacity],
  );
};
