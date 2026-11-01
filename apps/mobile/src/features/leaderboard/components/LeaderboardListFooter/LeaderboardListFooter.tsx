/**
 * LeaderboardListFooter — pagination control plus the optional neighbourhood
 * section, rendered below the ranked list.
 *
 * Returns null when there is nothing to show, so the list gets no footer at all
 * rather than an empty wrapper.
 */

import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { BusyIndicator, Icon, Text } from '@/design-system/components/atoms';

import { NeighborhoodSection } from '../NeighborhoodSection';

import { CHAMPION_GOLD, GOLD_06, GOLD_15 } from '../../constants/palette';

import type { LeaderboardNeighborhoodEntry } from '../../types/leaderboard.types';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

const styles = StyleSheet.create({
  // Holds a small ActivityIndicator's height while BusyIndicator waits its 300 ms.
  loadMoreSpinner: { alignItems: 'center', paddingVertical: 16, minHeight: 16 * 2 + 20 },
  viewMoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    paddingVertical: sp[3],
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 16,
    gap: 6,
    backgroundColor: GOLD_06,
    borderWidth: 1,
    borderColor: GOLD_15,
  },
  viewMoreTxt: {
    color: CHAMPION_GOLD,
  },
});

export interface LeaderboardListFooterProps {
  /** A further page is in flight. */
  isFetchingNextPage: boolean;
  /** There are more pages to request. */
  hasNextPage: boolean;
  onViewMore: () => void;
  /** Whether the neighbourhood section is expanded. */
  showNeighborhood: boolean;
  neighborhoodEntries: LeaderboardNeighborhoodEntry[];
  neighborhoodLoading: boolean;
}

const LeaderboardListFooterComponent: React.FC<LeaderboardListFooterProps> = ({
  isFetchingNextPage,
  hasNextPage,
  onViewMore,
  showNeighborhood,
  neighborhoodEntries,
  neighborhoodLoading,
}) => {
  const { t } = useTranslation();

  // While a page is loading the spinner replaces the button, so the user cannot
  // queue a second request for the same page.
  const showSpinner = isFetchingNextPage;
  const showViewMore = !isFetchingNextPage && hasNextPage;

  if (!showSpinner && !showViewMore && !showNeighborhood) return null;

  return (
    <>
      {showSpinner && (
        <View style={styles.loadMoreSpinner}>
          <BusyIndicator busy color={CHAMPION_GOLD} testID='leaderboard-next-page-busy' />
        </View>
      )}

      {showViewMore && (
        <Pressable style={styles.viewMoreBtn} onPress={onViewMore} accessibilityRole='button'>
          <Text variant='button' style={styles.viewMoreTxt}>
            {t('leaderboard.viewMore')}
          </Text>
          <Icon name='chevron-down-outline' family='Ionicons' size={16} color={CHAMPION_GOLD} />
        </Pressable>
      )}

      {showNeighborhood && (
        <NeighborhoodSection entries={neighborhoodEntries} isLoading={neighborhoodLoading} />
      )}
    </>
  );
};

export const LeaderboardListFooter = memo(LeaderboardListFooterComponent);
LeaderboardListFooter.displayName = 'LeaderboardListFooter';
