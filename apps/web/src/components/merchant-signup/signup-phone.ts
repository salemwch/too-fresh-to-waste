/**
 * The business phone on the merchant sign-up: eight national digits after a
 * fixed +216, as the field has always taken them. The API normalises and
 * validates the number itself (`INVALID_PHONE`); this only decides when the
 * form may be sent and what to prefill.
 */

const TN_PREFIX = '+216';
const TN_NATIONAL_DIGITS = /^\d{8}$/;

/** Eight digits, the length of every Tunisian number. */
export function isTunisianNationalNumber(digits: string): boolean {
  return TN_NATIONAL_DIGITS.test(digits);
}

/**
 * The national digits of the phone a Google listing shows (E.164), or `null`
 * when it shows none or a number outside Tunisia: the form then asks for one.
 */
export function listingPhoneDigits(e164: string | null | undefined): string | null {
  if (!e164?.startsWith(TN_PREFIX)) return null;
  const digits = e164.slice(TN_PREFIX.length);
  return isTunisianNationalNumber(digits) ? digits : null;
}

/** What the API receives. */
export function toE164(digits: string): string {
  return `${TN_PREFIX}${digits}`;
}

/** `+216 71 123 456`, as a number is written in Tunisia. */
export function formatTunisianNumber(digits: string): string {
  return `${TN_PREFIX} ${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5)}`;
}
