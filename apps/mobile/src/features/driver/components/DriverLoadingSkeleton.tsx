/**
 * A driver screen while its data loads: card-like rows (DESIGN.md §15.3),
 * unseen for their first 300 ms, in place of a full-screen spinner. Waits on
 * the phone itself (GPS, the permission dialog) keep their words instead; see
 * DriverOrdersListScreen.
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';

import { SkeletonRows } from '@/design-system/components/molecules/SkeletonRows';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp, radius } = spacingTokens;

/** A list's worth of rows on a phone screen. */
const ROWS = 5;
/** The order and earning rows' leading icon tile. */
const LEADING = { size: 40, borderRadius: radius.md } as const;

export interface DriverLoadingSkeletonProps {
  /** What is loading, for a screen reader. */
  label: string;
  testID?: string;
}

export const DriverLoadingSkeleton: React.FC<DriverLoadingSkeletonProps> = ({ label, testID }) => {
  const { colors } = useTheme();
  return (
    <View style={[styles.container, { backgroundColor: colors.surfaceVariant }]}>
      <SkeletonRows
        rows={ROWS}
        leading={LEADING}
        rowStyle={[styles.row, { backgroundColor: colors.surface }]}
        label={label}
        {...(testID !== undefined && { testID })}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: sp.lg,
  },
  row: {
    padding: sp.md,
    marginBottom: sp.md,
    borderRadius: radius.lg,
  },
});
