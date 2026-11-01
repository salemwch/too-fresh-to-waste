/**
 * BusyIndicator
 *
 * DESIGN.md §15.3 "Background: inline indicator, never block the screen": for
 * work behind content already on screen (a refresh, the next page of a list,
 * offers loading onto a map). Nothing for the first `LOADING_STATE_DELAY_MS`,
 * so a fast answer shows no indicator at all; then a small one, never an
 * overlay. Content still on its way gets a skeleton instead (SkeletonReveal).
 */

import React from 'react';
import { ActivityIndicator, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useTheme } from '@/design-system/providers';
import { useShowAfterDelay } from '@/hooks/useShowAfterDelay';

export interface BusyIndicatorProps {
  /** The work is running; the indicator appears once it has run 300 ms. */
  busy: boolean;
  /** Defaults to the theme primary; a screen with its own accent passes it. */
  color?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export const BusyIndicator: React.FC<BusyIndicatorProps> = ({ busy, color, style, testID }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  if (!useShowAfterDelay(busy)) return null;
  return (
    <View
      style={style}
      pointerEvents='none'
      {...(testID !== undefined && { testID })}
      accessible
      accessibilityRole='progressbar'
      accessibilityLabel={t('common.a11yLoading')}
      accessibilityHint={t('common.a11yLoadingHint')}
    >
      <ActivityIndicator size='small' color={color ?? theme.colors.primary} />
    </View>
  );
};
