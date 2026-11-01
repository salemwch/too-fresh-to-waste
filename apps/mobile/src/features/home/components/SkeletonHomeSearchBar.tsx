/**
 * SkeletonHomeSearchBar Component
 * Shimmer loading placeholder for HomeSearchBar.
 *
 * Layout:
 * - Search input skeleton (flex: 1)
 * - Filter button skeleton (48x48 circular)
 */

import { memo } from 'react';
import { View, StyleSheet } from 'react-native';

import {
  ShimmerBlock,
  useShimmerAnimation,
  useSkeletonReveal,
} from '@/design-system/components/atoms/ShimmerBlock';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

interface SkeletonHomeSearchBarProps {
  testID?: string;
}

const SkeletonHomeSearchBarComponent = ({
  testID = 'skeleton-home-search-bar',
}: SkeletonHomeSearchBarProps) => {
  const anim = useShimmerAnimation();

  const reveal = useSkeletonReveal();

  return (
    <View
      style={[styles.container, reveal.style]}
      testID={testID}
      accessibilityElementsHidden={reveal.accessibilityElementsHidden}
      importantForAccessibility={reveal.importantForAccessibility}
    >
      {/* Search Input Skeleton */}
      <View style={styles.searchInputWrapper}>
        <ShimmerBlock animValue={anim} style={styles.searchInputSkeleton} />
      </View>

      {/* Filter Button Skeleton */}
      <ShimmerBlock animValue={anim} style={styles.filterButtonSkeleton} />
    </View>
  );
};

SkeletonHomeSearchBarComponent.displayName = 'SkeletonHomeSearchBar';
export const SkeletonHomeSearchBar = memo(SkeletonHomeSearchBarComponent);

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: sp[3],
  },
  searchInputWrapper: {
    flex: 1,
  },
  searchInputSkeleton: {
    height: 48,
    borderRadius: 24,
  },
  filterButtonSkeleton: {
    width: 48,
    height: 48,
    borderRadius: 24,
  },
});
