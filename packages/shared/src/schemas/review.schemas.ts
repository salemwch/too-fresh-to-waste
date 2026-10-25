/**
 * Review Domain Zod Schemas
 *
 * Converted from backend class-validator DTOs (create-review.dto.ts).
 *
 * @module shared/schemas/review
 */
import { z } from 'zod';

import { ReviewStatus, ReviewType } from '../enums';

// ============================================================================
// Nested schemas
// ============================================================================

const DetailedRatingsSchema = z.object({
  foodQuality: z.number().min(1).max(5).optional(),
  serviceQuality: z.number().min(1).max(5).optional(),
  valueForMoney: z.number().min(1).max(5).optional(),
  packaging: z.number().min(1).max(5).optional(),
  pickupExperience: z.number().min(1).max(5).optional(),
  sustainability: z.number().min(1).max(5).optional(),
});

// ============================================================================
// Create Review
// ============================================================================

/**
 * The highlights a consumer can pick. A review is stars plus these chips: no
 * free text, no merchant reply (owner decision, 2026-10-24). The backend's
 * `REVIEW_HIGHLIGHTS` is this constant, and the mobile `HIGHLIGHT_OPTIONS` is
 * built from it.
 */
export const REVIEW_HIGHLIGHT_TAGS = [
  'food',
  'value',
  'staff',
  'packaged',
  'pickup',
  'eco',
] as const;

export type ReviewHighlightTag = (typeof REVIEW_HIGHLIGHT_TAGS)[number];

export const CreateReviewSchema = z.object({
  establishmentId: z.string().min(1, 'Establishment ID is required'),
  /** Every review is of a fulfilled order of the establishment (2026-10-25). */
  orderId: z.string().min(1, 'Order ID is required'),
  offerId: z.string().optional(),
  type: z.nativeEnum(ReviewType).optional().default(ReviewType.ESTABLISHMENT),
  overallRating: z.coerce
    .number()
    .int('Rating must be a whole number')
    .min(1, 'Rating must be at least 1')
    .max(5, 'Rating must be at most 5'),
  tags: z.array(z.enum(REVIEW_HIGHLIGHT_TAGS)).max(REVIEW_HIGHLIGHT_TAGS.length).optional(),
  /** @deprecated Sent by old app versions; the server ignores it. */
  comment: z.string().max(2000).optional(),
  /** @deprecated Sent by old app versions; the server derives it from `tags`. */
  detailedRatings: DetailedRatingsSchema.optional(),
  /** @deprecated Sent by old app versions; the server ignores it. */
  isRecommended: z.boolean().optional(),
});

export type CreateReviewInput = z.infer<typeof CreateReviewSchema>;

// ============================================================================
// Review Moderation (admin)
// ============================================================================

export const ReviewModerationSchema = z.object({
  status: z.nativeEnum(ReviewStatus),
  moderationReason: z.string().min(1).max(500).optional(),
});

export type ReviewModerationInput = z.infer<typeof ReviewModerationSchema>;

// ============================================================================
// Review Interaction
// ============================================================================

export const ReviewInteractionSchema = z.object({
  interactionType: z.enum(['helpful', 'not_helpful']),
});

export type ReviewInteractionInput = z.infer<typeof ReviewInteractionSchema>;

// ============================================================================
// Review Report
// ============================================================================

export const REPORT_REASONS = [
  'spam',
  'inappropriate',
  'fake',
  'offensive',
  'irrelevant',
  'other',
] as const;

export const ReviewReportSchema = z.object({
  reason: z.enum(REPORT_REASONS),
  additionalDetails: z.string().min(1).max(500).optional(),
});

export type ReviewReportInput = z.infer<typeof ReviewReportSchema>;

// ============================================================================
// Review Query
// ============================================================================

export const REVIEW_SORT_FIELDS = [
  'createdAt',
  'overallRating',
  'helpfulCount',
  'engagementScore',
] as const;

export const ReviewQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(10),
  status: z.nativeEnum(ReviewStatus).optional(),
  minRating: z.coerce.number().min(1).max(5).optional(),
  maxRating: z.coerce.number().min(1).max(5).optional(),
  type: z.nativeEnum(ReviewType).optional(),
  sortBy: z.enum(REVIEW_SORT_FIELDS).optional().default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).optional().default('desc'),
  establishmentId: z.string().optional(),
  reviewerId: z.string().optional(),
  verifiedPurchaseOnly: z
    .union([z.boolean(), z.literal('true'), z.literal('false')])
    .transform(val => val === true || val === 'true')
    .optional(),
  recommendedOnly: z
    .union([z.boolean(), z.literal('true'), z.literal('false')])
    .transform(val => val === true || val === 'true')
    .optional(),
  fromDate: z.string().datetime().optional(),
  toDate: z.string().datetime().optional(),
  tags: z.string().optional(),
});

export type ReviewQueryInput = z.infer<typeof ReviewQuerySchema>;

// ============================================================================
// Review Analytics
// ============================================================================

export const ReviewAnalyticsSchema = z.object({
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
  groupBy: z.enum(['day', 'week', 'month', 'year']).optional().default('month'),
  establishmentId: z.string().optional(),
  status: z.nativeEnum(ReviewStatus).optional(),
});

export type ReviewAnalyticsInput = z.infer<typeof ReviewAnalyticsSchema>;

// ============================================================================
// Bulk Review Moderation
// ============================================================================

export const BulkReviewModerationSchema = z.object({
  reviewIds: z.array(z.string()).min(1).max(100),
  action: z.enum(['approve', 'reject', 'flag', 'spam']),
  reason: z.string().min(1).max(500).optional(),
});

export type BulkReviewModerationInput = z.infer<typeof BulkReviewModerationSchema>;

// ============================================================================
// Sub-exports
// ============================================================================

export { DetailedRatingsSchema };
