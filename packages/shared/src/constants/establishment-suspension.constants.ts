/**
 * What an admin suspension is for. Stored on the store's stop and in the
 * audit; it changes one rule: a safety suspension always cancels the open
 * orders (food that may not be safe is not handed over).
 */
export const ESTABLISHMENT_SUSPENSION_KINDS = Object.freeze([
  'administrative',
  'subscription',
  'safety',
] as const);

export type EstablishmentSuspensionKind = (typeof ESTABLISHMENT_SUSPENSION_KINDS)[number];

/**
 * What an admin suspension does with the store's open orders: cancel them
 * (refunded, customers told) or keep them, so the store can still finish them.
 */
export const SUSPENSION_OPEN_ORDER_CHOICES = Object.freeze(['cancel', 'keep'] as const);

export type SuspensionOpenOrderChoice = (typeof SUSPENSION_OPEN_ORDER_CHOICES)[number];
