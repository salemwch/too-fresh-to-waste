/**
 * AfterPickupSheet - the one sheet that opens when a bag reaches the customer.
 *
 * It replaced two popups in a row (the donation thank-you, then the review
 * sheet). Three blocks, each dropped when it has nothing to say:
 *
 *   thank-you + donation   only when the order carried a donation; with the
 *                          goal choice inside it while gifts wait (GoalChoice
 *                          says nothing when none waits)
 *   rate your bag          only when the order is not rated on this phone
 *   want more points?      only while the link box is open for this bag
 *
 * "See how" hands over to the Write Review sheet; the screen closes this one
 * first (DESIGN.md §13.5: never a modal inside a modal).
 */

import { formatOfferPrice } from '@foodwaste/shared';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Icon, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { colorTokens, withAlpha } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { GoalChoice } from '@/features/donations/components/GoalChoice';
import { useSocialPostBox } from '@/features/loyalty/hooks/useSocialPostBox';
import { isBoxOpenFor } from '@/features/loyalty/utils/socialPostBox';

import { useReviewSubmission } from '../hooks/useReviewSubmission';

import { ReviewErrorRow, ReviewRatingFields } from './ReviewRatingFields';

const { base: sp, radius } = spacingTokens;

/** Minimum bottom padding when the device has no home indicator. */
const MIN_BOTTOM_PAD = 24;
const OVERLAY = withAlpha(colorTokens.base.neutral[1000], 0.45);

export interface AfterPickupDonation {
  amount: number;
  currency: string;
  /** Everyone's donations so far, when the stats have loaded. */
  together?: { total: number; meals: number };
}

interface AfterPickupSheetProps {
  visible: boolean;
  orderId: string;
  establishmentId: string;
  offerId?: string;
  shopName: string;
  /** Delivered rather than picked up: the thank-you says which. */
  delivered: boolean;
  /** Null when the order carried no donation: the block is dropped. */
  donation: AfterPickupDonation | null;
  /** Rated on this phone already: the rating block is dropped. */
  reviewed: boolean;
  /** The order is reviewed now: posted, queued offline, or already reviewed. */
  onReviewed: () => void;
  onSeeHow: () => void;
  /** "Not now", the backdrop or back. */
  onClose: () => void;
}

export const AfterPickupSheet: React.FC<AfterPickupSheetProps> = ({
  visible,
  orderId,
  establishmentId,
  offerId,
  shopName,
  delivered,
  donation,
  reviewed,
  onReviewed,
  onSeeHow,
  onClose,
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { data: box } = useSocialPostBox();
  const points = box?.points;
  // Same gate as ShareBagCard: a post earns points only for the bag the box is
  // open for, so this bag's sheet offers it only then.
  const canPost = isBoxOpenFor(box, orderId);
  const review = useReviewSubmission({
    orderId,
    establishmentId,
    ...(offerId ? { offerId } : {}),
    onReviewed,
  });

  return (
    <Modal
      visible={visible}
      transparent
      animationType='slide'
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable
        style={[styles.overlay, { backgroundColor: OVERLAY }]}
        onPress={onClose}
        accessible={false}
      >
        <Pressable
          accessible={false}
          onPress={() => undefined}
          style={[
            styles.sheet,
            {
              backgroundColor: theme.colors.surface,
              paddingBottom: Math.max(insets.bottom, MIN_BOTTOM_PAD),
            },
          ]}
          testID='after-pickup-sheet'
        >
          <View style={[styles.handle, { backgroundColor: theme.colors.outlineVariant }]} />
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
            {donation ? (
              <View style={[styles.block, { backgroundColor: theme.colors.successContainer }]}>
                <View style={styles.titleRow}>
                  <Icon
                    name='heart'
                    family='Ionicons'
                    size={22}
                    color={theme.colors.onSuccessContainer}
                  />
                  <Text
                    variant='cardTitle'
                    style={[styles.flexText, { color: theme.colors.onSuccessContainer }]}
                    accessibilityRole='header'
                  >
                    {t(delivered ? 'afterPickup.thanksDelivered' : 'afterPickup.thanksPickedUp')}
                  </Text>
                </View>
                <Text variant='body.small' style={{ color: theme.colors.onSurface }}>
                  {t('afterPickup.donationGave', {
                    amount: formatOfferPrice(donation.amount, donation.currency),
                  })}
                </Text>
                {donation.together ? (
                  <Text
                    variant='body.small'
                    weight='semibold'
                    style={{ color: theme.colors.onSuccessContainer }}
                  >
                    {t('afterPickup.donationTogether', {
                      total: formatOfferPrice(donation.together.total, donation.currency),
                      count: donation.together.meals,
                    })}
                  </Text>
                ) : null}
                {/* Where this gift (and any other waiting) goes: chosen here, at once. */}
                <GoalChoice />
              </View>
            ) : null}

            {!reviewed ? (
              <View
                style={[
                  styles.block,
                  styles.rateBlock,
                  { borderColor: theme.colors.secondary, backgroundColor: theme.colors.surface },
                ]}
              >
                <View style={styles.titleRow}>
                  <Text variant='cardTitle' style={styles.flexText} accessibilityRole='header'>
                    {t('orders.rateBag')}
                  </Text>
                  {points ? (
                    <View style={[styles.pill, { backgroundColor: theme.colors.secondary }]}>
                      <Text variant='badge' style={{ color: theme.colors.onSecondary }}>
                        {t('loyalty.pointsSigned', { sign: '+', count: points.review })}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <ReviewRatingFields
                  rating={review.rating}
                  onRate={review.setRating}
                  tags={review.tags}
                  onToggleTag={review.toggleTag}
                  prompt={
                    shopName
                      ? t('afterPickup.ratePrompt', { shop: shopName })
                      : t('reviews.rateYourExperience')
                  }
                />
                {review.submitError !== null && <ReviewErrorRow message={review.submitError} />}
                <Button
                  variant='primary'
                  size='lg'
                  fullWidth
                  disabled={!review.canSubmit}
                  loading={review.isPending}
                  onPress={review.submit}
                >
                  {points
                    ? t('afterPickup.sendReview', { count: points.review })
                    : t('reviews.submit')}
                </Button>
              </View>
            ) : null}

            {canPost ? (
              <View style={[styles.block, { backgroundColor: theme.colors.surfaceVariant }]}>
                <Text variant='cardTitle' accessibilityRole='header'>
                  {t('afterPickup.moreTitle')}
                </Text>
                <View style={styles.moreRow}>
                  <Icon
                    name='videocam-outline'
                    family='Ionicons'
                    size={18}
                    color={theme.colors.onSurfaceVariant}
                  />
                  <Text variant='body.small' style={styles.flexText}>
                    {t('afterPickup.moreVideo')}
                  </Text>
                  {points ? (
                    <Text variant='number'>
                      {t('loyalty.writeReview.pointsPill', { points: points.video })}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.moreRow}>
                  <Icon
                    name='camera-outline'
                    family='Ionicons'
                    size={18}
                    color={theme.colors.onSurfaceVariant}
                  />
                  <Text variant='body.small' style={styles.flexText}>
                    {t('afterPickup.morePhoto')}
                  </Text>
                  {points ? (
                    <Text variant='number'>
                      {t('loyalty.writeReview.pointsPill', { points: points.photo })}
                    </Text>
                  ) : null}
                </View>
                <Text variant='body.small' color='secondary'>
                  {t('afterPickup.moreBody')}
                </Text>
                <Button variant='outline' size='md' fullWidth onPress={onSeeHow}>
                  {t('afterPickup.seeHow')}
                </Button>
              </View>
            ) : null}

            <Button variant='ghost' size='md' fullWidth onPress={onClose}>
              {t('afterPickup.notNow')}
            </Button>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: radius['3xl'],
    borderTopRightRadius: radius['3xl'],
    paddingTop: sp[3],
    maxHeight: '92%',
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    marginBottom: sp[3],
  },
  content: { paddingHorizontal: sp[5], gap: sp[3], paddingBottom: sp.sm },
  block: { borderRadius: radius.xl, padding: sp.md, gap: sp.sm },
  rateBlock: { borderWidth: 1.5 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: sp.sm },
  flexText: { flex: 1 },
  pill: {
    borderRadius: radius.full,
    paddingHorizontal: sp.sm,
    paddingVertical: sp.xs,
  },
  moreRow: { flexDirection: 'row', alignItems: 'center', gap: sp.sm },
});
