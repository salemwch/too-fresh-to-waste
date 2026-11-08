import { OFFER_WEIGHT_KG, offerWeightKgOf } from '@foodwaste/shared';
import { toAsciiNumber } from '@/lib/ascii-digits';

/**
 * The weight-per-bag box of the create panel and the edit dialog. The rule
 * itself (bounds, the "1.5 kg" form the server takes) is `offer-weight` in
 * @foodwaste/shared; this only reads what a merchant types.
 */

/** Up to 2 integer digits and 3 decimals, once read as ASCII. */
const TYPED_WEIGHT = /^\d{1,2}(?:\.\d{1,3})?$/;

/** Longest thing the box accepts: "50.000". */
export const WEIGHT_INPUT_MAX_LENGTH = 6;

/**
 * The box as kg: `null` when left empty, `NaN` when it is not a weight in
 * range. A comma or `٫` is read as the decimal mark (`1,5`), and Arabic-Indic
 * digits as digits (`١٫٥`), as French and Arabic keyboards type them.
 */
export function parseWeightInput(raw: string): number | null {
  const typed = toAsciiNumber(raw.trim());
  if (typed === '') return null;
  if (!TYPED_WEIGHT.test(typed)) return Number.NaN;
  const kg = Number(typed);
  return kg >= OFFER_WEIGHT_KG.min && kg <= OFFER_WEIGHT_KG.max ? kg : Number.NaN;
}

/**
 * What the edit box opens on for a stored weight: "1.5" for "1.5 kg", the
 * stored text as it is when it is not in that form (an older free-text value,
 * shown so it is not lost), '' when there is none.
 */
export function weightInputOf(stored: string | undefined): string {
  if (stored === undefined || stored === '') return '';
  const kg = offerWeightKgOf(stored);
  return kg === null ? stored : String(kg);
}
