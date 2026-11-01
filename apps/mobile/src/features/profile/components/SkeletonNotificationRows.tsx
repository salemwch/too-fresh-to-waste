/**
 * The Settings "Notifications" card while its preferences load for the first
 * time: one placeholder per row the card will show (title, subtitle, switch),
 * so nothing moves when the rows arrive. The pulse pattern of the other
 * skeletons (`SkeletonBox` + `useShimmerAnimation('pulse')`).
 */

import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { SkeletonBox, useShimmerAnimation } from '@/design-system/components/atoms/ShimmerBlock';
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
  const color = theme.colors.outlineVariant;

  return (
    <View
      testID='settings-notifications-skeleton'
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
