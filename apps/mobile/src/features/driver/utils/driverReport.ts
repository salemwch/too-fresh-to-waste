/**
 * A report that does not end the delivery (`POST /drivers/orders/:id/reports`):
 * the reasons a driver can pick, when the form may be sent, and the copy for
 * each refusal. The order keeps its status whatever the answer.
 */

import type { DriverReportReason } from '../services/driver.service';

/**
 * No usable GPS fix (`readReportPosition`). `denied`: the app may not read the
 * location, as opposed to "none came". Here rather than beside the reader so the
 * sheet does not load the native location module just to read an error.
 */
export interface ReportLocationError {
  kind: 'report-location';
  denied: boolean;
}

export function isReportLocationError(error: unknown): error is ReportLocationError {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { kind?: unknown }).kind === 'report-location'
  );
}

/** In the order the sheet lists them: the customer, then the store, then the driver. */
export const REPORT_REASONS = [
  'CUSTOMER_UNREACHABLE',
  'CUSTOMER_NOT_AT_ADDRESS',
  'WRONG_ADDRESS',
  'STORE_CLOSED',
  'ORDER_NOT_READY',
  'ITEMS_MISSING',
  'VEHICLE_PROBLEM',
  'OTHER',
] as const satisfies readonly DriverReportReason[];

/*
 * Every reason the API accepts is listed: a reason added to the API's enum
 * fails the type-check here instead of being unreachable from the app.
 */
type UnlistedReason = Exclude<DriverReportReason, (typeof REPORT_REASONS)[number]>;
const everyReasonListed: [UnlistedReason] extends [never] ? true : never = true;
void everyReasonListed;

/** The API's `DRIVER_REPORT_NOTE_MAX`. */
export const REPORT_NOTE_MAX = 500;

/** OTHER says nothing by itself: it needs the driver's own words. */
export function reportNoteRequired(reason: DriverReportReason | null): boolean {
  return reason === 'OTHER';
}

/** A reason, and a non-blank note when the reason needs one. */
export function canSendReport(reason: DriverReportReason | null, note: string): boolean {
  if (reason === null) return false;
  return !reportNoteRequired(reason) || note.trim().length > 0;
}

export const REPORT_LIMIT_KEY = 'driver.reportLimitReached';

/** Every message a report that did not go out can show; each is in en / fr / ar. */
export const REPORT_ERROR_KEYS = [
  'driver.reportLocationDenied',
  'driver.reportLocationFailed',
  REPORT_LIMIT_KEY,
  'driver.reportFailedBody',
] as const;
export type ReportErrorKey = (typeof REPORT_ERROR_KEYS)[number];

/** The translation key for a report that did not go out. Never the server's text. */
export function reportErrorKey(error: unknown): ReportErrorKey {
  if (isReportLocationError(error)) {
    return error.denied ? 'driver.reportLocationDenied' : 'driver.reportLocationFailed';
  }
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
  // 409 DRIVER_REPORT_LIMIT_REACHED, the only conflict this route answers.
  if (status === 409) return REPORT_LIMIT_KEY;
  return 'driver.reportFailedBody';
}
