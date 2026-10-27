/**
 * What kind of thing was won.
 *
 * `GRAND_PRIZE` is whatever the community voted for that season — a phone, a
 * scooter, a hotel stay, a gym year, a voucher. The specific item is carried in
 * `prizeName` / `prizeCategory`, because the catalogue is admin-defined per
 * cycle and an enum cannot track it.
 *
 * `SMARTPHONE` is kept only so historical claims still read; nothing writes it.
 * @deprecated use `GRAND_PRIZE`.
 */
export enum PrizeType {
  GRAND_PRIZE = 'grand_prize',
  SMARTPHONE = 'smartphone',
  DISCOUNT = 'discount',
}

export enum PrizeClaimStatus {
  PENDING = 'pending',
  VERIFIED = 'verified',
  DELIVERED = 'delivered',
  REJECTED = 'rejected',
}

export interface PrizeClaimResponse {
  id: string;
  userId: string;
  prizeType: PrizeType;
  /**
   * The prize as the user was shown it — "Electric Scooter", "5 Days in a Hotel".
   * Snapshotted at claim time, so an admin editing the cycle's catalogue later
   * cannot rewrite what someone was told they won.
   */
  prizeName?: string;
  /** `PrizeCategory` from the voting cycle — PHONE, ELECTRIC_SCOOTER, … */
  prizeCategory?: string;
  /**
   * The discount, in percent, a DISCOUNT claim is worth: the season's percent
   * when it was claimed, kept on the claim. Absent on grand prize claims, and
   * from an API older than the field: read it through a fallback of 10.
   */
  discountPercent?: number;
  status: PrizeClaimStatus;
  rank: number;
  totalPoints: number;
  cycleNumber: number;
  establishmentId?: string;
  establishmentName?: string;
  voucherCode?: string;
  adminNotes?: string;
  verifiedAt?: string;
  deliveredAt?: string;
  createdAt: string;
}

/** No fields needed — rank is validated server-side from leaderboard. */
export type ClaimSmartphoneRequest = Record<string, never>;

export interface ClaimDiscountRequest {
  establishmentId: string;
}

export interface PrizeClaimStatusResponse {
  hasClaimed: boolean;
  claim: PrizeClaimResponse | null;
  eligiblePrizeType: PrizeType | null;
  rank: number | null;
  /**
   * Whether the ended season hit its community bag target.
   *
   * The grand prize is unlocked by the community goal, so when this is false
   * nobody wins one and every ranked user — the top ranks included — falls back
   * to the discount voucher. `eligiblePrizeType` already accounts for it; this
   * field is what lets the UI explain *why*.
   */
  targetReached: boolean;
  /**
   * How many top ranks win the grand prize this season — the admin sets it per
   * cycle. The app draws its prize cutoff here rather than assuming a number,
   * which is how the leaderboard came to say 3 while voting awarded 5.
   *
   * Null while no season has closed: there is no cutoff to report, and the
   * app keeps its own (it read 0 and could print "Top 0").
   */
  recipientCount: number | null;
  /**
   * The ended season's discount in percent, set by the admin per season (10
   * unless set). Optional because an API older than the field omits it: the
   * apps fall back to 10, the percent every season ran at before.
   */
  discountPercent?: number;
  /**
   * How many bags the caller missed the grand prize by: set only when the
   * season elected one and the bags alone kept this ranked player from it
   * (they would have won with them). Null otherwise; absent from a server
   * that predates it.
   */
  bagsShort?: number | null;
  /**
   * The same miss in full, set exactly when `bagsShort` is: the bags the
   * caller saved in the season against its minimum, and the season's dates,
   * for "Why a discount and not the grand prize?". Absent from a server that
   * predates it.
   */
  grandPrizeMiss?: GrandPrizeMiss | null;
}

export interface GrandPrizeMiss {
  /** Bags saved in the season, counted to its close as the winners were. */
  bagsSaved: number;
  /** The season's minimum for the grand prize, as the admin set it. */
  minimumBags: number;
  /** ISO dates of the season, as the admin set them. */
  seasonStartsAt: string;
  seasonEndsAt: string;
}
