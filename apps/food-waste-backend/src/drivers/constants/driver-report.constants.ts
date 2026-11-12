/**
 * Driver reports (T4 of `.claude/work/driver-settlement-rounds-and-reports.md`).
 * Imports nothing, so the schema and every DTO can share it without a cycle.
 */

/** What a driver can report without ending the delivery. */
export const DRIVER_REPORT_REASONS = [
  'CUSTOMER_UNREACHABLE',
  'CUSTOMER_NOT_AT_ADDRESS',
  'WRONG_ADDRESS',
  'STORE_CLOSED',
  'ORDER_NOT_READY',
  'ITEMS_MISSING',
  'VEHICLE_PROBLEM',
  'OTHER',
] as const;
export type DriverReportReason = (typeof DRIVER_REPORT_REASONS)[number];

/** REPORT: the order goes on. FAILURE: written by `fail`, which cancelled it. */
export const DRIVER_REPORT_KINDS = ['REPORT', 'FAILURE'] as const;
export type DriverReportKind = (typeof DRIVER_REPORT_KINDS)[number];

export const DRIVER_REPORT_REVIEW_STATUSES = ['OPEN', 'REVIEWED'] as const;
export type DriverReportReviewStatus = (typeof DRIVER_REPORT_REVIEW_STATUSES)[number];

/** Reports one driver may file on one order (FAILURE rows are not counted). */
export const MAX_DRIVER_REPORTS_PER_ORDER = 20;
export const DRIVER_REPORT_NOTE_MAX = 500;
export const DRIVER_REPORT_ADMIN_NOTE_MAX = 1000;

/** A phone's own estimate of its fix; above 10 km it says nothing about where the driver was. */
export const MAX_ACCURACY_METERS = 10_000;
