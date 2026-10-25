import { OrderIssueReason } from '../enums/order-issue.enum';

/**
 * Order cancellation and issue-report rules (owner decision 2026-10-21,
 * `.claude/work/order-issue-reports.md`). One source for the backend, which
 * enforces them, and the mobile app, which only decides what to show.
 */

/**
 * A consumer may cancel an order paid online for 30 minutes after the payment
 * succeeded (`order.paidAt`), and is refunded. After that the order stands and
 * a problem goes through an issue report instead.
 */
export const ONLINE_CANCEL_WINDOW_MS = 30 * 60 * 1000;

/**
 * An issue is reported within 24 hours: of the pickup or delivery for a bag
 * the consumer received, of the order's expiry for one they never got
 * (Terms 4.3).
 */
export const ORDER_ISSUE_REPORT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Reasons where support cannot judge the claim without seeing the food. */
export const ORDER_ISSUE_PHOTO_REQUIRED_REASONS: readonly OrderIssueReason[] = Object.freeze([
  OrderIssueReason.NOT_AS_DESCRIBED,
  OrderIssueReason.FOOD_SAFETY,
]);

/** Free text the consumer adds; required (at least the minimum) for OTHER. */
export const ORDER_ISSUE_DESCRIPTION_MAX = 1000;
export const ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER = 10;

/**
 * One photo per report. The upload limit applies to what the phone sends; the
 * server re-encodes it to WebP at most `ORDER_ISSUE_PHOTO_MAX_EDGE_PX` on its
 * long edge before storing it, so what is kept is far smaller.
 */
export const ORDER_ISSUE_PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const ORDER_ISSUE_PHOTO_MAX_EDGE_PX = 1600;
export const ORDER_ISSUE_PHOTO_MIME_TYPES: readonly string[] = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

/**
 * Every error code the API answers a problem report with
 * (`POST /orders/:orderId/issues`). Clients map each one to their own copy,
 * typed `Record<OrderIssueErrorCode, ...>` so a code added here does not
 * compile until it has one; the backend's `shared-error-codes.spec.ts` fails
 * until each is in its en / fr / ar error catalogs.
 */
export const ORDER_ISSUE_ERROR_CODES = Object.freeze([
  'ORDER_ISSUE_NOT_ELIGIBLE',
  'ORDER_ISSUE_WINDOW_CLOSED',
  'ORDER_ISSUE_ALREADY_REPORTED',
  'ORDER_ISSUE_PHOTO_REQUIRED',
  'ORDER_ISSUE_PHOTO_INVALID',
  'ORDER_ISSUE_DESCRIPTION_REQUIRED',
] as const);

export type OrderIssueErrorCode = (typeof ORDER_ISSUE_ERROR_CODES)[number];

/**
 * The error code a consumer cancel of an order paid online is refused with:
 * past the 30-minute window (`paidCancelDeadline` is in the past), or past
 * the states a cancellation can stop (`paidCancelDeadline` is null); either
 * way `canCancelPaidOrder` is false. Same parity checks as above.
 */
export const ORDER_CANCEL_ERROR_CODES = Object.freeze(['CANCEL_WINDOW_CLOSED'] as const);

export type OrderCancelErrorCode = (typeof ORDER_CANCEL_ERROR_CODES)[number];

/**
 * API-wide codes a problem report can also be answered with (not report
 * rules, so not `ORDER_ISSUE_*`): the upload size limit, the route's
 * throttle, and storage refusing the photo. Clients give each its own copy;
 * the backend's `shared-error-codes.spec.ts` fails until each is a catalog
 * code with en / fr / ar messages.
 */
export const ORDER_ISSUE_API_ERROR_CODES = Object.freeze([
  'PAYLOAD_TOO_LARGE',
  'TOO_MANY_REQUESTS',
  'FILE_UPLOAD_FAILED',
] as const);

export type OrderIssueApiErrorCode = (typeof ORDER_ISSUE_API_ERROR_CODES)[number];

/**
 * The codes a cancel is refused with because the order is past being
 * cancelled (not a paid order's window, which is `ORDER_CANCEL_ERROR_CODES`).
 * Same parity check as above.
 */
export const ORDER_NOT_CANCELLABLE_CODES = Object.freeze([
  'ORDER_NOT_CANCELLABLE',
  'ORDER_OUT_FOR_DELIVERY',
  'CANCELLATION_WINDOW_CLOSED',
  'CONFLICT',
] as const);

export type OrderNotCancellableCode = (typeof ORDER_NOT_CANCELLABLE_CODES)[number];
