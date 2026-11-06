/**
 * The Settings "Notifications" card while its preferences load for the first
 * time: one placeholder per row the card will show (title, subtitle, switch),
 * so nothing moves when the rows arrive. The pulse pattern of the other
 * skeletons (`SkeletonBox` + `useShimmerAnimation('pulse')`), revealed past
 * 300 ms by `useSkeletonReveal` spread on each skeleton's own root.
 *
 * The rows mount when Settings starts a wait, so they count from their own
 * mount. The saved-offers switch skeleton takes over from them mid-wait: it
 * takes `since` (when Settings began waiting), so the slot stays shown
 * instead of hiding for another 300 ms.
 */

import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import {
  SkeletonBox,
  useShimmerAnimation,
  useSkeletonReveal,
} from '@/design-system/components/atoms/ShimmerBlock';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp, radius } = spacingTokens;

/** A Switch's footprint, so the row keeps its height. */
const SWITCH_WIDTH = 44;
const SWITCH_HEIGHT = 24;

export interface SkeletonNotificationRowsProps {
  /** How many rows the card will show. */
  rows: number;
}

export const SkeletonNotificationRows = memo<SkeletonNotificationRowsProps>(({ rows }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const anim = useShimmerAnimation('pulse');
  const reveal = useSkeletonReveal();
  const color = theme.colors.outlineVariant;

  return (
    <View
      testID='settings-notifications-skeleton'
      style={reveal.style}
      accessibilityElementsHidden={reveal.accessibilityElementsHidden}
      importantForAccessibility={reveal.importantForAccessibility}
      accessible
      accessibilityLabel={t('common.loading')}
      accessibilityHint={t('common.a11yLoadingHint')}
    >
      {Array.from({ length: rows }, (_, index) => (
        <View
          key={index}
          testID='settings-notifications-skeleton-row'
          style={[styles.row, { borderBottomColor: theme.colors.outlineVariant }]}
        >
          <View style={styles.text}>
            <SkeletonBox animValue={anim} width='55%' height={16} color={color} />
            <SkeletonBox
              animValue={anim}
              width='85%'
              height={12}
              color={color}
              style={styles.subtitle}
            />
          </View>
          <SkeletonBox
            animValue={anim}
            width={SWITCH_WIDTH}
            height={SWITCH_HEIGHT}
            borderRadius={radius.full}
            color={color}
          />
        </View>
      ))}
    </View>
  );
});

SkeletonNotificationRows.displayName = 'SkeletonNotificationRows';

export interface SkeletonSwitchProps {
  testID?: string;
  /** When the wait began (`Date.now()`), when it began before this mount. */
  since?: number;
}

/** One row's Switch while its value loads, same footprint and same delay. */
export const SkeletonSwitch = memo<SkeletonSwitchProps>(({ testID, since }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const anim = useShimmerAnimation('pulse');
  const reveal = useSkeletonReveal(since);

  return (
    <View
      {...(testID !== undefined && { testID })}
      style={reveal.style}
      accessibilityElementsHidden={reveal.accessibilityElementsHidden}
      importantForAccessibility={reveal.importantForAccessibility}
      accessible
      accessibilityLabel={t('common.loading')}
      accessibilityHint={t('common.a11yLoadingHint')}
    >
      <SkeletonBox
        animValue={anim}
        width={SWITCH_WIDTH}
        height={SWITCH_HEIGHT}
        borderRadius={radius.full}
        color={theme.colors.outlineVariant}
      />
    </View>
  );
});

SkeletonSwitch.displayName = 'SkeletonSwitch';

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: sp[3],
    borderBottomWidth: 1,
  },
  text: {
    flex: 1,
    marginEnd: sp[3],
  },
  subtitle: {
    marginTop: sp.xs,
  },
});
