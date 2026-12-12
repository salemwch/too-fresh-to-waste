import type { PipelineStage } from 'mongoose';

import { DonationAllocation } from '../schemas/user-donation.schema';

/**
 * The two aggregations of `GET /donations/stats` that would otherwise grow
 * with every gift ever given, each read through an index (explain-checked in
 * `donation-stats-cache.integration.spec.ts`). Kept here so the service and
 * that check run the very same stages.
 */

/**
 * TND of the order gifts still waiting for their goal. The `choiceDeadline`
 * predicate is what lets the planner use the partial index
 * `pending_gifts_by_deadline` (every PENDING gift has a deadline): it reads
 * the gifts of the last 24 hours, not the collection. The schema's aggregate
 * hook adds the deleted and refunded filters.
 */
export const PENDING_TOTAL_PIPELINE: PipelineStage[] = [
  { $match: { allocation: DonationAllocation.PENDING, choiceDeadline: { $type: 'date' } } },
  { $group: { _id: null, total: { $sum: '$amount' } } },
];

/**
 * Customers who gave to a goal, all time, each once: the contributor rows
 * grouped by customer. The `$sort` on `userId` lets the planner walk
 * `contributors_by_user` instead of the collection.
 */
export const CONTRIBUTORS_ALL_TIME_PIPELINE: PipelineStage[] = [
  { $sort: { userId: 1 } },
  { $group: { _id: '$userId' } },
  { $count: 'count' },
];
