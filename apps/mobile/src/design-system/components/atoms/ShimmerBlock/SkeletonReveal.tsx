/**
 * SkeletonReveal
 *
 * Mount a skeleton for exactly as long as the wait lasts. It holds its place
 * from the first frame, so nothing moves when the data lands, but stays
 * invisible (and silent to a screen reader) for the first
 * `LOADING_STATE_DELAY_MS`: an answer inside that window never flashes a
 * placeholder (DESIGN.md §15.3).
 *
 * `useSkeletonReveal()` gives the props to spread on a skeleton's own root
 * (no extra view, so a full-screen root keeps its flex); `<SkeletonReveal>`
 * wraps one that cannot take them.
 *
 * `since` (a `Date.now()` value) counts the window from when the wait began
 * rather than from this mount: a skeleton that takes over from another one
 * mid-wait shows at once if the wait is already past the window, so the slot
 * never goes blank again.
 */

import React, { useEffect, useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { LOADING_STATE_DELAY_MS, useShowAfterDelay } from '@/hooks/useShowAfterDelay';

const styles = StyleSheet.create({
  hidden: { opacity: 0 },
});

export interface SkeletonRevealProps {
  style: StyleProp<ViewStyle>;
  accessibilityElementsHidden: boolean;
  importantForAccessibility: 'auto' | 'no-hide-descendants';
}

const HIDDEN: SkeletonRevealProps = {
  style: styles.hidden,
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants',
};

const SHOWN: SkeletonRevealProps = {
  style: null,
  accessibilityElementsHidden: false,
  importantForAccessibility: 'auto',
};

const pastWindow = (since: number) => Date.now() - since >= LOADING_STATE_DELAY_MS;

/** True once the wait that began at `since` passes the window; false while `since` is absent. */
function useShownSince(since: number | undefined): boolean {
  const [shown, setShown] = useState(() => since !== undefined && pastWindow(since));
  useEffect(() => {
    if (since === undefined || shown) return undefined;
    const left = LOADING_STATE_DELAY_MS - (Date.now() - since);
    const timer = setTimeout(() => setShown(true), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [since, shown]);
  return shown;
}

/** Hidden until the wait passes the §15.3 window; stable objects, no allocation per render. */
export function useSkeletonReveal(since?: number): SkeletonRevealProps {
  const afterMount = useShowAfterDelay(true);
  const afterSince = useShownSince(since);
  return afterMount || afterSince ? SHOWN : HIDDEN;
}

export interface SkeletonRevealWrapperProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export const SkeletonReveal: React.FC<SkeletonRevealWrapperProps> = ({
  children,
  style,
  testID,
}) => {
  const reveal = useSkeletonReveal();
  return (
    <View
      {...(testID !== undefined && { testID })}
      style={[style, reveal.style]}
      accessibilityElementsHidden={reveal.accessibilityElementsHidden}
      importantForAccessibility={reveal.importantForAccessibility}
    >
      {children}
    </View>
  );
};
