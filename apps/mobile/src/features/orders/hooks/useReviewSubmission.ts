/**
 * Rating an order: the stars and highlight tags, and sending them online or
 * queued offline. One hook for both places a review is written (the review
 * sheet and the after-pickup sheet), so they post the same body and treat the
 * same answers the same way.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { reviewsService, type ReviewSubmission } from '@/features/offers/services/reviewsService';
import {
  isReviewAlreadyDone,
  REVIEW_ALREADY_REVIEWED_KEY,
  reviewErrorKey,
} from '@/features/orders/utils/reviewErrors';
import { offlineWriteQueue } from '@/services/OfflineWriteQueue';
import { offlineManager } from '@/utils/offlineManager';
import { showErrorToast, showInfoToast, showSuccessToast } from '@/utils/toast';

import { ReviewType } from '@foodwaste/shared';

import type { ReviewTag } from '@/features/offers/utils/reviewComment';

interface ReviewTarget {
  orderId: string;
  establishmentId: string;
  offerId?: string;
  /** The order is reviewed now: posted, queued offline, or already reviewed. */
  onReviewed: () => void;
}

export function useReviewSubmission({
  orderId,
  establishmentId,
  offerId,
  onReviewed,
}: ReviewTarget) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [rating, setRating] = useState(0);
  const [tags, setTags] = useState<readonly ReviewTag[]>([]);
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
      tags: [...tags],
    }),
    [tags, rating, establishmentId, orderId, offerId],
  );

  const { mutate: submitReview, isPending } = useMutation({
    mutationFn: () => reviewsService.createReview(buildRequest()),
    onSuccess: () => {
      setSubmitError(null);
      void queryClient.invalidateQueries({
        queryKey: ['establishment-review-summary', establishmentId],
      });
      showSuccessToast(t('reviews.thankYou'));
      onReviewed();
    },
    onError: (error: unknown) => {
      // "Reviewed" is a flag on this phone, so a second device or a reinstall
      // can submit an order that already has the user's review. The order is
      // reviewed: close and mark it, as the offline replay does for the same
      // answer (offlineHandlers), rather than ask to retry what cannot succeed.
      if (isReviewAlreadyDone(error)) {
        setSubmitError(null);
        showInfoToast(t(REVIEW_ALREADY_REVIEWED_KEY));
        onReviewed();
        return;
      }
      setSubmitError(t(reviewErrorKey(error)));
    },
  });

  const toggleTag = useCallback((tag: ReviewTag) => {
    setTags(prev => (prev.includes(tag) ? prev.filter(k => k !== tag) : [...prev, tag]));
  }, []);

  /**
   * Offline reviews are queued rather than lost. A review is still correct when
   * it lands minutes later — nothing else depends on its timing — so unlike
   * checkout it is safe to defer.
   */
  const submit = useCallback(() => {
    if (offlineManager.isOffline()) {
      const result = offlineWriteQueue.enqueue({
        id: `REVIEW_SUBMIT:${orderId}`,
        type: 'REVIEW_SUBMIT',
        payload: buildRequest(),
      });
      // Not kept: keep the sheet open with the review in it, so nothing the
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
      onReviewed();
      return;
    }

    submitReview();
  }, [buildRequest, orderId, submitReview, onReviewed, t]);

  return {
    rating,
    setRating,
    tags,
    toggleTag,
    submit,
    isPending,
    submitError,
    canSubmit: rating > 0 && !isPending,
  };
}
