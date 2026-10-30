/**
 * What a favourite-back push may say, re-read from MongoDB at dispatch
 * (Task 5 builds it). Nothing here comes from planning time.
 */
export interface FavoriteBackFacts {
  offerId: string;
  /** Sanitised (no control or formatting characters), not yet cut to length. */
  shopName: string;
  /** An unknown type prints the default emoji. */
  establishmentType: string;
  newPrice: number;
  /** The original price, only when it is above the new one. */
  oldPrice: number | null;
  currency: string;
  /** Bags orderable now (`availableBags`), at least 1. */
  bagsLeft: number;
  pickupFrom: Date;
  pickupUntil: Date;
  /** The shop's owner and the offer's merchant: never told about their own offer. */
  ownerIds: readonly string[];
}
