/**
 * The codes the choice of a gift's goal refuses with (`POST
 * /donations/me/choice`) that a client words itself: DONATION_NOTHING_PENDING
 * (409) means no gift of the customer waits any more - an earlier choice, on
 * another screen or phone, or the 24 h sequence rule gave them their goal
 * first, and the choice is final. Typing a client's code or `Record` over
 * this list fails its type-check when a code is added, removed or renamed.
 */
export const DONATION_CHOICE_ERROR_CODES = Object.freeze(['DONATION_NOTHING_PENDING'] as const);

export type DonationChoiceErrorCode = (typeof DONATION_CHOICE_ERROR_CODES)[number];
