/**
 * A positive TND amount typed by an admin (float, handover). Accepts `.` / `,`
 * / the Arabic decimal separator and Arabic-Indic digits; at most 3 decimals
 * (a millime). Returns `null` for zero, negatives and anything ambiguous - the
 * direction of a handover is chosen separately, never typed as a sign.
 *
 * Same rules as the driver app's `features/driver/utils/deliveryCash.ts`.
 */

import { toAsciiNumber } from '@foodwaste/shared';

const AMOUNT = /^\d+(?:\.\d{1,3})?$/u;

export function parseCashAmount(text: string): number | null {
  const normalised = toAsciiNumber(text.trim());
  if (!AMOUNT.test(normalised)) {
    return null;
  }
  const value = Number(normalised);
  return Number.isFinite(value) && value > 0 ? value : null;
}
