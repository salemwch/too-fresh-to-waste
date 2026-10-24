import IoniconsIcon from '@react-native-vector-icons/ionicons';

type IconName = React.ComponentProps<typeof IoniconsIcon>['name'];
import { useMutation, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Modal, Pressable, ScrollView } from 'react-native';

import { Text, Button } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { reviewsService, type ReviewSubmission } from '@/features/offers/services/reviewsService';
import {
  HIGHLIGHT_LABEL_KEYS,
  REVIEW_TAG_HIGHLIGHTS,
  type ReviewHighlightKey,
  type ReviewTag,
} from '@/features/offers/utils/reviewComment';
import {
  isReviewAlreadyDone,
  REVIEW_ALREADY_REVIEWED_KEY,
  reviewErrorKey,
} from '@/features/orders/utils/reviewErrors';
import { offlineWriteQueue } from '@/services/OfflineWriteQueue';
import { offlineManager } from '@/utils/offlineManager';
import { showErrorToast, showInfoToast, showSuccessToast } from '@/utils/toast';

import { REVIEW_HIGHLIGHT_TAGS, ReviewType } from '@foodwaste/shared';

import { spacingTokens } from '@/design-system/tokens/spacing';

import { colorTokens } from '@/design-system/tokens/colors';

const { base: sp } = spacingTokens;

// ─── Highlight options ────────────────────────────────────────────────────────

interface HighlightOption {
  /** Sent as the review tag. */
  key: ReviewTag;
  icon: IconName;
  detailedKey: ReviewHighlightKey;
}

/** One icon per tag; keyed by the shared tag type, so a new tag does not compile without one. */
const HIGHLIGHT_ICONS: Readonly<Record<ReviewTag, IconName>> = Object.freeze({
  food: 'restaurant-outline',
  value: 'cash-outline',
  staff: 'happy-outline',
  packaged: 'cube-outline',
  pickup: 'flash-outline',
  eco: 'leaf-outline',
});

// The chips are the shared closed set (`REVIEW_HIGHLIGHT_TAGS`, the one the
// backend and the web read), in its order. The tag -> highlight mapping comes
// from the one table every review screen reads (`REVIEW_TAG_HIGHLIGHTS`), so a
// chip and the sentence written from its tag cannot disagree.
const HIGHLIGHT_OPTIONS: readonly HighlightOption[] = REVIEW_HIGHLIGHT_TAGS.map(key => ({
  key,
  icon: HIGHLIGHT_ICONS[key],
  detailedKey: REVIEW_TAG_HIGHLIGHTS[key],
}));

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
  const queryClient = useQueryClient();

  const [rating, setRating] = useState(0);
  const [selected, setSelected] = useState<HighlightOption[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Built once and shared by the online and offline paths, so a queued review
  // is byte-identical to one submitted live.
  //
  // A review is stars plus highlight tags, nothing else. No `comment`: every
  // screen writes the sentence from rating + tags in the reader's language
  // (`reviewDisplayText`). No `detailedRatings` or `isRecommended`: the server
  // derives both from the rating and the tags (.claude/work/structured-reviews.md).
  const buildRequest = useCallback(
    (): ReviewSubmission => ({
      type: ReviewType.ORDER,
      establishmentId,
      orderId,
      ...(offerId ? { offerId } : {}),
      overallRating: rating,
      tags: selected.map(h => h.key),
    }),
    [selected, rating, establishmentId, orderId, offerId],
  );

  const { mutate: submitReview, isPending } = useMutation({
    mutationFn: () => reviewsService.createReview(buildRequest()),
    onSuccess: () => {
      setSubmitError(null);
      void queryClient.invalidateQueries({
        queryKey: ['establishment-review-summary', establishmentId],
      });
      showSuccessToast(t('reviews.thankYou'));
      onSuccess();
    },
    onError: (error: unknown) => {
      // "Reviewed" is a flag on this phone, so a second device or a reinstall
      // can submit an order that already has the user's review. The order is
      // reviewed: close and mark it, as the offline replay does for the same
      // answer (offlineHandlers), rather than ask to retry what cannot succeed.
      if (isReviewAlreadyDone(error)) {
        setSubmitError(null);
        showInfoToast(t(REVIEW_ALREADY_REVIEWED_KEY));
        onSuccess();
        return;
      }
      setSubmitError(t(reviewErrorKey(error)));
    },
  });

  const toggleHighlight = (option: HighlightOption) => {
    setSelected(prev =>
      prev.some(h => h.key === option.key)
        ? prev.filter(h => h.key !== option.key)
        : [...prev, option],
    );
  };

  /**
   * Offline reviews are queued rather than lost. A review is still correct when
   * it lands minutes later — nothing else depends on its timing — so unlike
   * checkout it is safe to defer.
   */
  const handleSubmit = useCallback(() => {
    if (offlineManager.isOffline()) {
      const result = offlineWriteQueue.enqueue({
        id: `REVIEW_SUBMIT:${orderId}`,
        type: 'REVIEW_SUBMIT',
        payload: buildRequest(),
      });
      // Not kept: keep the modal open with the review in it, so nothing the
      // user wrote is lost and they can send it once they are back online.
      if (result === 'full') {
        showErrorToast(t('offlineQueue.full'), t('offlineQueue.fullHint'));
        return;
      }
      if (result === 'not-saved') {
        showErrorToast(t('reviews.offlineNotSaved'), t('reviews.offlineNotSavedHint'));
        return;
      }
      showSuccessToast(t('reviews.savedOffline'));
      onSuccess();
      return;
    }

    submitReview();
  }, [buildRequest, orderId, submitReview, onSuccess, t]);

  const primaryColor = theme.colors.primary;
  const canSubmit = rating > 0 && !isPending;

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
            {/* Star rating */}
            <Text size='sm' color='secondary' style={styles.sectionLabel}>
              {t('reviews.rateYourExperience')}
            </Text>
            <View style={styles.starsRow}>
              {[1, 2, 3, 4, 5].map(star => (
                <Pressable
                  key={star}
                  onPress={() => setRating(star)}
                  accessibilityRole='button'
                  accessibilityLabel={t('orders.a11yRateStar', { count: star })}
                  accessibilityHint={t('orders.a11yRateStarHint', { rating: star })}
                >
                  <IoniconsIcon
                    name={star <= rating ? 'star' : 'star-outline'}
                    size={40}
                    color={star <= rating ? primaryColor : colorTokens.base.neutral[300]}
                  />
                </Pressable>
              ))}
            </View>

            {/* Highlight chips — only appear after star selection */}
            {rating > 0 && (
              <>
                <Text size='sm' color='secondary' style={styles.sectionLabel}>
                  {t('reviews.whatDidYouLike')}
                </Text>
                <View style={styles.chipsGrid}>
                  {HIGHLIGHT_OPTIONS.map(option => {
                    const isActive = selected.some(h => h.key === option.key);
                    return (
                      <Pressable
                        key={option.key}
                        onPress={() => toggleHighlight(option)}
                        accessibilityRole='button'
                        accessibilityState={{ selected: isActive }}
                        style={[
                          styles.chip,
                          {
                            borderColor: isActive ? primaryColor : theme.colors.outlineVariant,
                            backgroundColor: isActive
                              ? primaryColor + CHIP_TINT_ALPHA
                              : TRANSPARENT,
                          },
                        ]}
                      >
                        <IoniconsIcon
                          name={option.icon}
                          size={18}
                          color={isActive ? primaryColor : theme.colors.onSurfaceVariant}
                        />
                        <Text
                          size='sm'
                          weight={isActive ? 'semibold' : 'regular'}
                          style={{ color: isActive ? primaryColor : theme.colors.onSurface }}
                        >
                          {t(HIGHLIGHT_LABEL_KEYS[option.detailedKey])}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            )}
          </ScrollView>

          {/* Inline error */}
          {submitError !== null && (
            <View style={[styles.errorRow, { backgroundColor: theme.colors.errorContainer }]}>
              <IoniconsIcon
                name='alert-circle-outline'
                size={16}
                color={theme.colors.onErrorContainer}
              />
              <Text
                size='sm'
                style={[styles.inlineErrorText, { color: theme.colors.onErrorContainer }]}
              >
                {submitError}
              </Text>
            </View>
          )}

          {/* Submit */}
          <Button
            variant='primary'
            size='lg'
            disabled={!canSubmit}
            loading={isPending}
            onPress={handleSubmit}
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

/** 12/255 alpha suffix — a ~7% tint of the primary colour behind an active chip. */
const CHIP_TINT_ALPHA = '12';
const TRANSPARENT = 'transparent';

const styles = StyleSheet.create({
  // Static half of the error row; the colour stays inline because it is
  // theme-dependent and cannot live in a static StyleSheet.
  inlineErrorText: { flex: 1 },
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
  sectionLabel: {
    marginBottom: sp[3],
    marginTop: 4,
  },
  starsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: sp[5],
  },
  chipsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: sp[5],
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1.5,
    borderRadius: 20,
    paddingHorizontal: sp[3],
    paddingVertical: 8,
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 8,
    padding: 10,
    marginTop: 8,
    gap: 6,
  },
  submitBtn: {
    marginTop: 8,
  },
});
