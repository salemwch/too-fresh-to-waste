/**
 * SkeletonReveal
 *
 * Mount it for exactly as long as the wait lasts. Its skeleton holds its place
 * from the first frame, so nothing moves when the data lands, but stays
 * invisible (and silent to a screen reader) for the first
 * `LOADING_STATE_DELAY_MS`: an answer inside that window never flashes a
 * placeholder (DESIGN.md §15.3).
 */

import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useShowAfterDelay } from '@/hooks/useShowAfterDelay';

export interface SkeletonRevealProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export const SkeletonReveal: React.FC<SkeletonRevealProps> = ({ children, style, testID }) => {
  const shown = useShowAfterDelay(true);
  return (
    <View
      {...(testID !== undefined && { testID })}
      style={[style, !shown && styles.hidden]}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
    >
      {children}
    </View>
  );
};

const styles = StyleSheet.create({
  hidden: { opacity: 0 },
});
