import type { ApiSchemas, CycleStatus, LocalisedText } from '@foodwaste/shared';

/**
 * Request payloads come from the generated OpenAPI types. The response rows
 * below are still hand-mirrored: the voting admin endpoints declare no
 * response schema, so there is nothing to generate them from.
 */
export type PrizeCategoryValue = ApiSchemas['CreatePrizeOptionDto']['category'];

type VotingCycleResponse = ApiSchemas['VotingCycleResponseDto'];

interface PrizeOptionData {
  _id: string;
  /** The default, and the English copy. Always present. */
  name: string;
  /** Optional variants an admin supplied. Resolve via resolveLocalisedText. */
  nameI18n?: LocalisedText;
  description: string;
  descriptionI18n?: LocalisedText;
  imageUrl?: string;
  category: PrizeCategoryValue;
  value: string;
}

interface VotingWinnerData {
  prizeId: string;
  name: string;
  /**
   * Optional for the same reason as the cycle counters below. One person one
   * vote: equals `voterCount` (a season tallied before then weighted votes by
   * points). Read `voterCount`.
   */
  totalWeightedVotes?: number;
  voterCount?: number;
  announcedAt: string;
}

/**
 * A row as the admin list actually returns it.
 *
 * The counters are optional because the API can genuinely omit them. The
 * endpoint returns whole documents with no projection, so a cycle written
 * before a field existed on the schema simply has no such key — and
 * `seasonBagTarget` is declared `required` with no default, so nothing
 * backfills it on read. Typing them as plain `number` was a promise the
 * backend does not keep: `.toLocaleString()` on the missing one threw and
 * blanked the whole admin voting page over a single legacy row.
 *
 * Read them through `formatCount` from `@/lib/format`, which renders an em dash
 * for a value that is not there.
 */
export interface VotingCycleRow {
  _id: string;
  name: string;
  status: CycleStatus;
  cycleNumber: number;
  cycleStartDate: string;
  cycleEndDate: string;
  seasonBagTarget?: number;
  seasonBagProgress?: number;
  minimumBags?: number;
  recipientCount?: number;
  /**
   * The season discount in percent. Absent from an API older than the field:
   * read through `resolveSeasonDiscountPercent`, which falls back to 10.
   */
  discountPercent?: number;
  prizes: PrizeOptionData[];
  winner: VotingWinnerData | null;
  /**
   * On: when the season ends, the next half-year season starts by itself as a
   * copy of this one. Optional like the counters above: a season read from an
   * API older than the field has none, and the server's default is on. Read it
   * through `isAutoNextSeason`. Typed from the generated response DTO, so a
   * rename on the server breaks type-check here.
   */
  autoNextSeason?: VotingCycleResponse['autoNextSeason'];
  ballotOpensAt: string | null;
  /**
   * The instant the server refuses votes from (excluded): the season's end for
   * seasons opened from the half-year seasons on; an older season can carry an
   * earlier one, or none. Read it through `ballotCloseInstant`.
   */
  ballotClosesAt: string | null;
  snapshotReady: boolean;
  createdAt: string;
}

/** A season stored without the switch runs with the server's default: on. */
export function isAutoNextSeason(cycle: Pick<VotingCycleRow, 'autoNextSeason'>): boolean {
  return cycle.autoNextSeason !== false;
}

/**
 * The season requests, as generated. `discountPercent` and `autoNextSeason`
 * are optional on both: left out, the server applies its default (10, on) and
 * an edit leaves them as they are. Types are generated with
 * `--default-non-nullable=false`, so a field with a default stays optional.
 */
export type CreateCyclePayload = ApiSchemas['CreateCycleDto'];

export type UpdateCyclePayload = ApiSchemas['UpdateCycleDto'];

export interface CycleStatsData {
  results: Array<{
    prizeId: string;
    name: string;
    /** One person one vote: equals `voterCount`. Read `voterCount`. */
    totalWeightedVotes: number;
    voterCount: number;
  }>;
  totalVoters: number;
  totalEligible: number;
  participationRate: number;
}

export interface AdminWinnerRow {
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  rank: number;
  pointsSnapshot: number;
  hasClaimed: boolean;
  claimStatus: string | null;
  voucherCode: string | null;
  establishmentName: string | null;
}

export interface PrizeClaimRow {
  _id: string;
  userId: { _id: string; firstName: string; lastName: string; email: string } | string;
  prizeType: 'smartphone' | 'discount';
  status: 'pending' | 'verified' | 'delivered' | 'rejected';
  rank: number;
  totalPoints: number;
  cycleNumber: number;
  source: 'bag_goal' | 'voting';
  /** A discount claim's percent, kept from its season; absent on older claims (10). */
  discountPercent?: number;
  establishmentName?: string;
  voucherCode?: string;
  adminNotes?: string;
  verifiedAt?: string;
  deliveredAt?: string;
  createdAt: string;
}

export type UpdatePrizeClaimPayload = ApiSchemas['UpdatePrizeClaimDto'];
