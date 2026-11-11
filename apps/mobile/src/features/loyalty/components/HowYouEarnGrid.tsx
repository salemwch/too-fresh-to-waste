/**
 * HowYouEarnGrid
 * 2x2 grid showing ways to earn points. "Write Review" and "Refer Friend"
 * open a sheet; "Write Review" shows the most one bag can earn (its review plus
 * a video post, two separate awards), from the server, or "See how" until it
 * is known.
 */

import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Pressable } from 'react-native';

import { Card, Icon, Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

interface EarnMethod {
  icon: string;
  labelKey: string;
  /** Points awarded, shown through `loyalty.pointsSigned`. The review card's come from the server. */
  points: number | null;
  color: string;
  bgColor: string;
  key: 'save-bag' | 'review' | 'login' | 'refer';
}

const EARN_METHODS: EarnMethod[] = [
  {
    key: 'save-bag',
    icon: 'bag-handle-outline',
    labelKey: 'loyalty.earnSaveBag',
    points: 10,
    color: colorTokens.base.success[500],
    bgColor: '#D1FAE5',
  },
  {
    key: 'review',
    icon: 'chatbubble-ellipses-outline',
    labelKey: 'loyalty.earnWriteReview',
    points: null,
    color: '#6366F1',
    bgColor: '#E0E7FF',
  },
  {
    key: 'login',
    icon: 'flame-outline',
    labelKey: 'loyalty.earnDailyLogin',
    points: 2,
    color: colorTokens.base.warning[500],
    bgColor: '#FEF3C7',
  },
  {
    key: 'refer',
    icon: 'people-outline',
    labelKey: 'loyalty.earnReferFriend',
    points: 50,
    color: '#EC4899',
    bgColor: '#FCE7F3',
  },
];

interface HowYouEarnGridProps {
  onReferPress?: () => void;
  onReviewPress?: () => void;
  /** The most one bag earns: review points plus a video post's; null until the server says. */
  reviewUpTo?: number | null;
}

const EarnCard: React.FC<{ method: EarnMethod; points: string; onPress?: () => void }> = ({
  method,
  points,
  onPress,
}) => {
  const { t } = useTranslation();

  const card = (
    <Card variant='elevated' style={styles.earnCard}>
      <View style={[styles.iconCircle, { backgroundColor: method.bgColor }]}>
        <Icon name={method.icon} family='Ionicons' size={24} color={method.color} />
      </View>
      <Text variant='label.large' style={styles.earnLabel}>
        {t(method.labelKey)}
      </Text>
      <Text variant='number' style={[styles.earnPoints, { color: method.color }]}>
        {points}
      </Text>
    </Card>
  );

  if (onPress) {
    return (
      <Pressable
        style={styles.cardWrapper}
        onPress={onPress}
        accessibilityRole='button'
        accessibilityLabel={t(method.labelKey)}
        accessibilityHint={t('loyalty.a11yEarnPointsHint')}
      >
        {card}
      </Pressable>
    );
  }
  return <View style={styles.cardWrapper}>{card}</View>;
};

const HowYouEarnGridComponent: React.FC<HowYouEarnGridProps> = ({
  onReferPress,
  onReviewPress,
  reviewUpTo = null,
}) => {
  const { t } = useTranslation();

  const pointsOf = (method: EarnMethod): string => {
    if (method.points !== null)
      return t('loyalty.pointsSigned', { sign: '+', count: method.points });
    return reviewUpTo !== null
      ? t('loyalty.earnWriteReviewUpTo', { sign: '+', count: reviewUpTo })
      : t('loyalty.earnWriteReviewSeeHow');
  };
  const pressOf = (method: EarnMethod): (() => void) | undefined =>
    method.key === 'refer' ? onReferPress : method.key === 'review' ? onReviewPress : undefined;

  return (
    <View style={styles.container}>
      <Text variant='sectionTitle' style={styles.sectionTitle}>
        {t('loyalty.howYouEarn')}
      </Text>
      <View style={styles.grid}>
        {EARN_METHODS.map(method => {
          const onPress = pressOf(method);
          return (
            <EarnCard
              key={method.key}
              method={method}
              points={pointsOf(method)}
              {...(onPress ? { onPress } : {})}
            />
          );
        })}
      </View>
    </View>
  );
};

export const HowYouEarnGrid = memo(HowYouEarnGridComponent);
HowYouEarnGridComponent.displayName = 'HowYouEarnGrid';

const styles = StyleSheet.create({
  container: {
    marginBottom: 16,
  },
  sectionTitle: {
    marginBottom: sp[3],
    paddingHorizontal: 4,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: sp[3],
  },
  cardWrapper: {
    width: '47%',
  },
  // The cells of a row stretch to the tallest one (a label that wraps in French
  // or at a large font size); the card fills its cell so the two cards of a row
  // stay the same height, and the points sit on its bottom edge, level across
  // the row.
  earnCard: {
    flex: 1,
    width: '100%',
    padding: 16,
    alignItems: 'center',
    borderRadius: 16,
  },
  iconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
  },
  earnLabel: {
    marginBottom: 4,
    textAlign: 'center',
  },
  earnPoints: {
    marginTop: 'auto',
  },
});
