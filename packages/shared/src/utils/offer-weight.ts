/**
 * The weight of one unit (one bag) a merchant may state on an offer.
 *
 * One rule, read by the backend's `CreateOfferDto` (and so `UpdateOfferDto`),
 * the zod offer schema and the web dashboard's create and edit forms. The
 * sustainability figures count a stated weight as it is, with no type
 * multiplier (`analytics.service.ts`), so a value outside these bounds is
 * refused here rather than silently replaced by an estimate there.
 */
export const OFFER_WEIGHT_KG = Object.freeze({ min: 0.1, max: 50 });

/**
 * `estimatedWeight` as it is sent and stored: a number of kg with at most 3
 * decimals and a dot, then " kg" ("1.5 kg"). The analytics weight reader
 * parses exactly this (number, then unit).
 */
const OFFER_WEIGHT_PATTERN = /^(\d{1,2}(?:\.\d{1,3})?) kg$/;

/** The kg of a weight in the sent form and inside the bounds, else null. */
export function offerWeightKgOf(value: string): number | null {
  const match = OFFER_WEIGHT_PATTERN.exec(value);
  if (!match?.[1]) return null;
  const kg = Number(match[1]);
  return kg >= OFFER_WEIGHT_KG.min && kg <= OFFER_WEIGHT_KG.max ? kg : null;
}

/**
 * Whether `estimatedWeight` may be written: a weight in the sent form, or ''
 * to clear it (an edit removing the weight).
 */
export function isOfferWeight(value: string): boolean {
  return value === '' || offerWeightKgOf(value) !== null;
}

/** The sent form of a weight in kg: 1.5 -> "1.5 kg". */
export function formatOfferWeight(kg: number): string {
  return `${kg} kg`;
}
