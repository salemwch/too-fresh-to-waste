/**
 * SkeletonRows - a list's rows while they load: an optional leading tile
 * (avatar circle or icon square), a title line and a subtitle line. The pulse
 * of the other skeletons; unseen for its first 300 ms, place held
 * (useSkeletonReveal, DESIGN.md §15.3).
 */

import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../../../providers';
import { SkeletonBox, useShimmerAnimation, useSkeletonReveal } from '../../atoms/ShimmerBlock';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

/** Title and subtitle line heights, as in SkeletonNotificationRows. */
const TITLE_HEIGHT = 16;
const SUBTITLE_HEIGHT = 12;

export interface SkeletonRowsProps {
  rows: number;
  /** The row's leading avatar or icon tile, at its real size and corner radius. */
  leading?: { size: number; borderRadius: number };
  /** The real row's container style, so the skeleton has its padding and borders. */
  rowStyle?: StyleProp<ViewStyle>;
  /** What is loading, for a screen reader. */
  label: string;
  testID?: string;
}

export const SkeletonRows = memo<SkeletonRowsProps>(
  ({ rows, leading, rowStyle, label, testID }) => {
    const theme = useTheme();
    const { t } = useTranslation();
    const anim = useShimmerAnimation('pulse');
    const reveal = useSkeletonReveal();
    const color = theme.colors.outlineVariant;

    return (
      <View
        {...(testID !== undefined && { testID })}
        style={reveal.style}
        accessibilityElementsHidden={reveal.accessibilityElementsHidden}
        importantForAccessibility={reveal.importantForAccessibility}
        accessible
        accessibilityRole='progressbar'
        accessibilityLabel={label}
        accessibilityHint={t('common.a11yLoadingHint')}
      >
        {Array.from({ length: rows }, (_, index) => (
          <View key={index} style={[styles.row, rowStyle]}>
            {leading !== undefined && (
              <SkeletonBox
                animValue={anim}
                width={leading.size}
                height={leading.size}
                borderRadius={leading.borderRadius}
                color={color}
                style={styles.leading}
              />
            )}
            <View style={styles.text}>
              <SkeletonBox animValue={anim} width='60%' height={TITLE_HEIGHT} color={color} />
              <SkeletonBox
                animValue={anim}
                width='40%'
                height={SUBTITLE_HEIGHT}
                color={color}
                style={styles.subtitle}
              />
            </View>
          </View>
        ))}
      </View>
    );
  },
);

SkeletonRows.displayName = 'SkeletonRows';

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  leading: {
    marginEnd: sp[3],
  },
  text: {
    flex: 1,
  },
  subtitle: {
    marginTop: sp.xs,
  },
});
