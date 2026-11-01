/**
 * SkeletonOrderCard Component
 * Shimmer loading placeholder matching OrderCard layout exactly.
 */

import React, { memo } from 'react';
import { View, StyleSheet, Platform } from 'react-native';

import {
  ShimmerBlock,
  useShimmerAnimation,
  useSkeletonReveal,
} from '@/design-system/components/atoms/ShimmerBlock';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { colorTokens } from '@/design-system/tokens/colors';

const { base: sp } = spacingTokens;

const SHIMMER_BASE = colorTokens.base.neutral[100];
const SURFACE = '#FFFFFF';

const SkeletonOrderCardComponent: React.FC = () => {
  const anim = useShimmerAnimation();
  const colors: [string, string, string] = [
    SHIMMER_BASE,
    colorTokens.base.neutral[200],
    SHIMMER_BASE,
  ];

  const reveal = useSkeletonReveal();

  return (
    <View
      style={[styles.card, reveal.style]}
      accessibilityElementsHidden={reveal.accessibilityElementsHidden}
      importantForAccessibility={reveal.importantForAccessibility}
    >
      {/* Status badge placeholder */}
      <ShimmerBlock animValue={anim} colors={colors} style={styles.statusPlaceholder} />

      {/* Top row: thumbnail + text */}
      <View style={styles.topRow}>
        <ShimmerBlock animValue={anim} colors={colors} style={styles.thumbnail} />
        <View style={styles.infoColumn}>
          <ShimmerBlock animValue={anim} colors={colors} style={styles.titleLine} />
          <ShimmerBlock animValue={anim} colors={colors} style={styles.subtitleLine} />
          <ShimmerBlock animValue={anim} colors={colors} style={styles.orderNumLine} />
        </View>
      </View>

      {/* Pickup row placeholder */}
      <ShimmerBlock animValue={anim} colors={colors} style={styles.pickupLine} />

      {/* Divider */}
      <View style={styles.divider} />

      {/* Bottom row */}
      <View style={styles.bottomRow}>
        <ShimmerBlock animValue={anim} colors={colors} style={styles.qtyBlock} />
        <ShimmerBlock animValue={anim} colors={colors} style={styles.priceBlock} />
      </View>
    </View>
  );
};

export const SkeletonOrderCard = memo(SkeletonOrderCardComponent);

const styles = StyleSheet.create({
  card: {
    backgroundColor: SURFACE,
    borderRadius: 16,
    padding: 16,
    marginBottom: sp[3],
    position: 'relative',
    overflow: 'hidden',
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.06,
        shadowRadius: 12,
      },
      android: { elevation: 3 },
    }),
  },
  statusPlaceholder: {
    position: 'absolute',
    top: 12,
    insetInlineEnd: 12,
    width: 64,
    height: 22,
    borderRadius: 8,
    zIndex: 1,
  },
  topRow: {
    flexDirection: 'row',
    marginBottom: 14,
    paddingEnd: 80,
  },
  thumbnail: {
    width: 64,
    height: 64,
    borderRadius: 12,
  },
  infoColumn: {
    flex: 1,
    marginStart: sp[3],
    justifyContent: 'center',
    gap: 6,
  },
  titleLine: {
    width: '80%',
    height: 16,
    borderRadius: 4,
  },
  subtitleLine: {
    width: '55%',
    height: 12,
    borderRadius: 4,
  },
  orderNumLine: {
    width: '35%',
    height: 11,
    borderRadius: 4,
  },
  pickupLine: {
    width: '65%',
    height: 14,
    borderRadius: 4,
    marginBottom: sp[3],
  },
  divider: {
    height: 1,
    backgroundColor: SHIMMER_BASE,
    marginBottom: sp[3],
  },
  bottomRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  qtyBlock: {
    width: 60,
    height: 16,
    borderRadius: 4,
  },
  priceBlock: {
    width: 90,
    height: 18,
    borderRadius: 4,
  },
});
