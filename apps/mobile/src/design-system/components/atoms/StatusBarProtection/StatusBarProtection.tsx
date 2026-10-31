/**
 * The band over the status bar's inset (DESIGN.md §19-E48).
 *
 * Painted with the screen's own background token, so under edge-to-edge the
 * status-bar icons sit on a known ground instead of on whatever scrolled under
 * them. Render it as the last child of the screen's root view (after the
 * scroll view) so it sits above the content. It takes no touches and is hidden
 * from screen readers: it is decoration over the system's own bar.
 *
 * - No `opacity`: always opaque. For a headerless screen with no hero.
 * - With the `opacity` from `useStatusBarProtection`: clear over a hero, opaque
 *   once the content reaches the bar.
 *
 * Symmetric (start 0, end 0), so RTL draws it identically.
 */

import React, { memo, useMemo } from 'react';
import { Animated, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export interface StatusBarProtectionProps {
  /** The screen's background: a theme colour or the screen's fixed token. */
  readonly color: string;
  /** From `useStatusBarProtection`; omitted, the band is opaque. */
  readonly opacity?: Animated.AnimatedInterpolation<number> | number;
  readonly testID?: string;
}

export const STATUS_BAR_PROTECTION_TEST_ID = 'status-bar-protection';

const StatusBarProtectionComponent: React.FC<StatusBarProtectionProps> = ({
  color,
  opacity = 1,
  testID = STATUS_BAR_PROTECTION_TEST_ID,
}) => {
  const { top } = useSafeAreaInsets();
  const style = useMemo(
    () => [styles.band, { height: top, backgroundColor: color, opacity }],
    [top, color, opacity],
  );

  return (
    <Animated.View
      testID={testID}
      style={style}
      accessibilityElementsHidden
      importantForAccessibility='no-hide-descendants'
    />
  );
};

export const StatusBarProtection = memo(StatusBarProtectionComponent);
StatusBarProtection.displayName = 'StatusBarProtection';

const styles = StyleSheet.create({
  band: {
    position: 'absolute',
    top: 0,
    start: 0,
    end: 0,
    pointerEvents: 'none',
  },
});
