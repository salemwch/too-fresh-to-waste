import { formatOfferPrice } from '@foodwaste/shared';
import React, { memo } from 'react';
import { readingGradient } from '@/utils/rtl';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Pressable, Platform } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';

import { Text, Icon } from '@/design-system/components/atoms';

import { useDonationStats, usePendingDonations } from '../hooks/useDonations';
import { hoursLeft } from '../utils/choiceDeadline';
import { colorTokens, withAlpha } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp, radius } = spacingTokens;

const WHITE = '#FFFFFF';
const WHITE_70 = 'rgba(255,255,255,0.7)';
const NOTICE_BG = withAlpha(colorTokens.base.neutral[0], 0.92);
const NOTICE_INK = colorTokens.base.neutral[900];

interface DonationImpactCardProps {
  onPress: () => void;
}

const DonationImpactCardComponent: React.FC<DonationImpactCardProps> = ({ onPress }) => {
  const { t } = useTranslation();
  const { data: stats } = useDonationStats();
  const { data: pending } = usePendingDonations();

  // Gifts waiting for their goal: the card says how much and how long is left;
  // its tap (DonationImpact) opens the choice.
  let notice: string | null = null;
  if (pending !== undefined && pending.count > 0) {
    const amount = formatOfferPrice(pending.amount, pending.currency);
    const hours = hoursLeft(pending.earliestDeadline, Date.now());
    notice =
      hours === null || hours === 0
        ? t('donations.choice.cardNoticeNow', { amount })
        : t('donations.choice.cardNotice', { amount, count: hours });
  }

  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: 'rgba(232, 117, 106, 0.08)', borderless: false }}
      style={({ pressed }) => [Platform.OS === 'ios' && pressed && { opacity: 0.85 }]}
      accessibilityRole='button'
      accessibilityLabel={
        notice === null
          ? t('navigation.communityImpact')
          : `${t('navigation.communityImpact')}, ${notice}`
      }
      accessibilityHint={t('donations.seeHowWeHelp')}
    >
      <LinearGradient
        colors={['#E8756A', '#D4547A', '#B8488E']}
        start={readingGradient(0, 1).start}
        end={readingGradient(0, 1).end}
        style={styles.card}
      >
        <View style={styles.cardLeft}>
          <Text variant='label.medium' style={styles.label}>
            {t('profile.community')}
          </Text>
          <Text variant='sectionTitle' style={styles.title}>
            {t('donations.mercyImpact')}
          </Text>
          <Text variant='body.small' style={styles.sub}>
            {stats
              ? t('donations.heartsJoined', { count: stats.totalContributors })
              : t('donations.seeHowWeHelp')}
          </Text>
          {notice !== null ? (
            <View style={styles.notice} testID='donation-card-notice'>
              <View style={styles.noticeDot} />
              <Text variant='body.small' weight='semibold' style={styles.noticeText}>
                {notice}
              </Text>
            </View>
          ) : null}
        </View>
        <View style={styles.cardRight}>
          <Icon name='heart' family='Ionicons' size={36} color='rgba(255,255,255,0.4)' />
          <Icon
            name='chevron-forward'
            family='Ionicons'
            size={20}
            color={WHITE_70}
            style={styles.chevron}
          />
        </View>
      </LinearGradient>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    paddingHorizontal: sp[5],
    paddingVertical: 18,
    marginBottom: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    shadowColor: '#D4547A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 5,
  },
  cardLeft: {
    flex: 1,
  },
  label: {
    color: WHITE_70,
    textTransform: 'uppercase',
    marginBottom: 2,
  },
  title: {
    color: WHITE,
    marginBottom: 4,
  },
  sub: {
    color: 'rgba(255,220,220,0.85)',
  },
  /** A white pill on the gradient: the one line on the card that asks for something. */
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: sp.sm,
    marginTop: sp.sm,
    paddingHorizontal: sp.sm,
    paddingVertical: sp.xs,
    borderRadius: radius.full,
    backgroundColor: NOTICE_BG,
  },
  /** The Profile tab's red number, echoed: the same error red. */
  noticeDot: {
    width: sp.sm,
    height: sp.sm,
    borderRadius: radius.full,
    backgroundColor: colorTokens.base.error[500],
  },
  noticeText: {
    flexShrink: 1,
    color: NOTICE_INK,
  },
  cardRight: {
    alignItems: 'center',
  },
  chevron: {
    marginTop: sp[3],
  },
});

DonationImpactCardComponent.displayName = 'DonationImpactCard';
export const DonationImpactCard = memo(DonationImpactCardComponent);
