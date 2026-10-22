/**
 * Order issue reports (`.claude/work/order-issue-reports.md`).
 *
 * Hand-mirrored from the backend `order-issues` contract because the module is
 * being built in parallel and its OpenAPI schema is not generated yet. Replace
 * with `ApiSchemas[...]` once `pnpm generate` in packages/shared emits it.
 */

import type { OrderIssueReason, OrderIssueStatus } from '@foodwaste/shared';

/** GET /orders/:orderId/issue - the consumer's report on that order. */
export interface OrderIssueSummary {
  reason: OrderIssueReason;
  status: OrderIssueStatus;
  createdAt: string;
}

/** POST /orders/:orderId/issues response. */
export interface OrderIssueCreated extends OrderIssueSummary {
  id: string;
}

/** One photo picked on the device, ready for a multipart upload. */
export interface OrderIssuePhoto {
  uri: string;
  type: string;
  fileName: string;
}

export interface ReportOrderIssueInput {
  reason: OrderIssueReason;
  description?: string;
  photo?: OrderIssuePhoto;
}
