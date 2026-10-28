/**
 * The stars and highlight chips of a review, and its inline error. Controlled:
 * the state lives in `useReviewSubmission`, so the review sheet and the
 * after-pickup sheet show the same fields over the same state.
 */

import IoniconsIcon from '@react-native-vector-icons/ionicons';
import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';
import {
  HIGHLIGHT_LABEL_KEYS,
  REVIEW_TAG_HIGHLIGHTS,
  type ReviewHighlightKey,
  type ReviewTag,
} from '@/features/offers/utils/reviewComment';

import { REVIEW_HIGHLIGHT_TAGS } from '@foodwaste/shared';

type IconName = React.ComponentProps<typeof IoniconsIcon>['name'];

const { base: sp } = spacingTokens;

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

const STARS = [1, 2, 3, 4, 5] as const;

/** 12/255 alpha suffix — a ~7% tint of the primary colour behind an active chip. */
const CHIP_TINT_ALPHA = '12';
const TRANSPARENT = 'transparent';

interface ReviewRatingFieldsProps {
  rating: number;
  onRate: (rating: number) => void;
  tags: readonly ReviewTag[];
  onToggleTag: (tag: ReviewTag) => void;
  /** The question above the stars. */
  prompt: string;
}

const ReviewRatingFieldsComponent: React.FC<ReviewRatingFieldsProps> = ({
  rating,
  onRate,
  tags,
  onToggleTag,
  prompt,
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const primaryColor = theme.colors.primary;

  return (
    <View>
      <Text variant='body.small' color='secondary' style={styles.sectionLabel}>
        {prompt}
      </Text>
      <View style={styles.starsRow}>
        {STARS.map(star => (
          <Pressable
            key={star}
            onPress={() => onRate(star)}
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
          <Text variant='body.small' color='secondary' style={styles.sectionLabel}>
            {t('reviews.whatDidYouLike')}
          </Text>
          <View style={styles.chipsGrid}>
            {HIGHLIGHT_OPTIONS.map(option => {
              const isActive = tags.includes(option.key);
              return (
                <Pressable
                  key={option.key}
                  onPress={() => onToggleTag(option.key)}
                  accessibilityRole='button'
                  accessibilityState={{ selected: isActive }}
                  style={[
                    styles.chip,
                    {
                      borderColor: isActive ? primaryColor : theme.colors.outlineVariant,
                      backgroundColor: isActive ? primaryColor + CHIP_TINT_ALPHA : TRANSPARENT,
                    },
                  ]}
                >
                  <IoniconsIcon
                    name={option.icon}
                    size={18}
                    color={isActive ? primaryColor : theme.colors.onSurfaceVariant}
                  />
                  <Text
                    variant='label.medium'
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
    </View>
  );
};

export const ReviewRatingFields = memo(ReviewRatingFieldsComponent);
ReviewRatingFieldsComponent.displayName = 'ReviewRatingFields';

/** The review's inline error, under the fields and above the send button. */
export const ReviewErrorRow: React.FC<{ message: string }> = ({ message }) => {
  const theme = useTheme();
  return (
    <View style={[styles.errorRow, { backgroundColor: theme.colors.errorContainer }]}>
      <IoniconsIcon name='alert-circle-outline' size={16} color={theme.colors.onErrorContainer} />
      <Text
        variant='body.small'
        style={[styles.inlineErrorText, { color: theme.colors.onErrorContainer }]}
      >
        {message}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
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
  // Static half of the error row; the colour stays inline because it is
  // theme-dependent and cannot live in a static StyleSheet.
  inlineErrorText: { flex: 1 },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 8,
    padding: 10,
    marginTop: 8,
    gap: 6,
  },
});
