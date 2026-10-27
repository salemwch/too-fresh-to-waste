import IoniconsIcon from '@react-native-vector-icons/ionicons';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Modal, Pressable, ScrollView } from 'react-native';

import { Text, Button } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { useReviewSubmission } from '../hooks/useReviewSubmission';

import { ReviewErrorRow, ReviewRatingFields } from './ReviewRatingFields';

const { base: sp } = spacingTokens;

// ─── Props ────────────────────────────────────────────────────────────────────

interface Props {
  visible: boolean;
  orderId: string;
  establishmentId: string;
  offerId?: string;
  storeName?: string;
  onClose: () => void;
  /** The order is reviewed now: posted, queued offline, or already reviewed. */
  onSuccess: () => void;
}

// ─── Component ────────────────────────────────────────────────────────────────

export const ReviewModal: React.FC<Props> = ({
  visible,
  orderId,
  establishmentId,
  offerId,
  storeName,
  onClose,
  onSuccess,
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const review = useReviewSubmission({
    orderId,
    establishmentId,
    ...(offerId ? { offerId } : {}),
    onReviewed: onSuccess,
  });

  return (
    <Modal visible={visible} transparent animationType='slide' onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: theme.colors.surface }]}>
          {/* Header */}
          <View style={styles.header}>
            <Text weight='bold' size='lg'>
              {t('orders.rateBag')}
            </Text>
            {storeName ? (
              <Text size='sm' color='secondary'>
                {storeName}
              </Text>
            ) : null}
            <Pressable
              onPress={onClose}
              style={styles.closeBtn}
              accessibilityRole='button'
              accessibilityLabel={t('common.close')}
              accessibilityHint={t('orders.a11yCloseReview')}
            >
              <IoniconsIcon name='close' size={22} color={theme.colors.onSurfaceVariant} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false}>
            <ReviewRatingFields
              rating={review.rating}
              onRate={review.setRating}
              tags={review.tags}
              onToggleTag={review.toggleTag}
              prompt={t('reviews.rateYourExperience')}
            />
          </ScrollView>

          {review.submitError !== null && <ReviewErrorRow message={review.submitError} />}

          {/* Submit */}
          <Button
            variant='primary'
            size='lg'
            disabled={!review.canSubmit}
            loading={review.isPending}
            onPress={review.submit}
            style={styles.submitBtn}
          >
            {t('reviews.submit')}
          </Button>
        </View>
      </View>
    </Modal>
  );
};

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: sp[5],
    paddingTop: sp[5],
    paddingBottom: 36,
    maxHeight: '85%',
  },
  header: {
    marginBottom: sp[5],
  },
  closeBtn: {
    position: 'absolute',
    top: 0,
    insetInlineEnd: 0,
    padding: 4,
  },
  submitBtn: {
    marginTop: 8,
  },
});
