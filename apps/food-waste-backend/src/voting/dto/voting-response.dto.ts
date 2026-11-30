import { CycleStatus, PrizeCategory } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';

/**
 * The bodies the voting routes send, as JSON: a season document (ids as
 * strings, dates as ISO strings) and what is computed around it. Documented
 * so the HTTP specs hold every 2xx body to `packages/shared/openapi.json`
 * (`test/helpers/api-contract.ts`). Fields a stored document may lack are
 * optional; the server sends more than is listed (`__v`, freeze bookkeeping).
 */

export class LocalisedTextResponseDto {
  @ApiPropertyOptional({ type: String })
  fr?: string;

  @ApiPropertyOptional({ type: String })
  ar?: string;
}

export class PrizeOptionResponseDto {
  @ApiProperty({ type: String })
  _id!: string;

  @ApiProperty({ type: String, description: 'The default, and the English copy.' })
  name!: string;

  @ApiPropertyOptional({ type: () => LocalisedTextResponseDto })
  nameI18n?: LocalisedTextResponseDto;

  @ApiProperty({ type: String })
  description!: string;

  @ApiPropertyOptional({ type: () => LocalisedTextResponseDto })
  descriptionI18n?: LocalisedTextResponseDto;

  @ApiPropertyOptional({ type: String })
  imageUrl?: string;

  @ApiProperty({ enum: PrizeCategory })
  category!: PrizeCategory;

  @ApiProperty({ type: String })
  value!: string;
}

export class VotingWinnerResponseDto {
  @ApiProperty({ type: String })
  prizeId!: string;

  @ApiProperty({ type: String })
  name!: string;

  @ApiProperty({
    type: Number,
    description: 'One person, one vote: equal to voterCount (kept for installed apps).',
  })
  totalWeightedVotes!: number;

  @ApiProperty({ type: Number, description: 'Votes for the prize; 0 when nobody voted.' })
  voterCount!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  announcedAt!: string;
}

export class VotingCycleResponseDto {
  @ApiProperty({ type: String })
  _id!: string;

  @ApiProperty({ type: String })
  name!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description:
      '00:00 Africa/Tunis on 1 January or 1 July (seasons stored before 2026-11-22 may differ).',
  })
  cycleStartDate!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: "00:00 Africa/Tunis on the next half-year's first day; not part of the season.",
  })
  cycleEndDate!: string;

  @ApiProperty({ type: Number })
  seasonBagTarget!: number;

  @ApiProperty({ type: Number })
  seasonBagProgress!: number;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  seasonGoalMetAt?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  ballotOpensAt?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: 'Voting stays open until the season ends: the season end date.',
  })
  ballotClosesAt?: string;

  @ApiProperty({ type: Number })
  cycleNumber!: number;

  @ApiProperty({ enum: CycleStatus })
  status!: CycleStatus;

  @ApiProperty({ type: Number, description: 'Bags in the season a player needs to vote and win.' })
  minimumBags!: number;

  @ApiProperty({ type: Number, description: 'How many top ranks win the voted prize.' })
  recipientCount!: number;

  @ApiProperty({ type: Number, description: 'The discount every other ranked player gets.' })
  discountPercent!: number;

  @ApiProperty({
    type: Boolean,
    description:
      'Auto mode: when the season ends the next half-year starts by itself as a copy of this one.',
  })
  autoNextSeason!: boolean;

  @ApiProperty({ type: () => [PrizeOptionResponseDto] })
  prizes!: PrizeOptionResponseDto[];

  @ApiPropertyOptional({ type: () => VotingWinnerResponseDto })
  winner?: VotingWinnerResponseDto;

  @ApiPropertyOptional({ type: String })
  winnerPrizeId?: string;

  @ApiPropertyOptional({ type: String })
  createdBy?: string;

  @ApiProperty({ type: Boolean, nullable: true, description: 'True only on the live season.' })
  isLive!: boolean | null;

  @ApiProperty({ type: Boolean })
  snapshotReady!: boolean;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  standingsFrozenAt?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  createdAt?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  updatedAt?: string;
}

export class VoteResponseDto {
  @ApiProperty({ type: String })
  _id!: string;

  @ApiProperty({ type: String })
  cycleId!: string;

  @ApiProperty({ type: String })
  userId!: string;

  @ApiProperty({ type: String })
  prizeId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  votedAt!: string;
}

export class VotingEligibilityResponseDto {
  @ApiProperty({ type: Boolean })
  canVote!: boolean;

  @ApiPropertyOptional({
    type: String,
    enum: ['ALREADY_VOTED', 'NOT_ENOUGH_BAGS', 'BALLOT_NOT_OPEN'],
  })
  reason?: string;

  @ApiProperty({ type: Number, description: 'Bags saved in the season up to now.' })
  userBagsInCycle!: number;

  @ApiProperty({ type: Number })
  requiredBags!: number;

  @ApiProperty({
    type: Number,
    description: 'The account points. No longer a vote weight: one person, one vote.',
  })
  pointsSnapshot!: number;
}

/** `null` for an absent season, eligibility or vote (OpenAPI 3.0 has no nullable `$ref`). */
const orNull = (ref: string) => ({
  anyOf: [{ $ref: ref }, { type: 'object' as const, nullable: true, enum: [null] }],
});

export class ActiveVotingResponseDto {
  @ApiProperty(orNull(getSchemaPath(VotingCycleResponseDto)))
  cycle!: VotingCycleResponseDto | null;

  @ApiProperty(orNull(getSchemaPath(VotingEligibilityResponseDto)))
  eligibility!: VotingEligibilityResponseDto | null;

  @ApiProperty(orNull(getSchemaPath(VoteResponseDto)))
  myVote!: VoteResponseDto | null;
}

export class PrizeTallyRowResponseDto {
  @ApiProperty({ type: String })
  prizeId!: string;

  @ApiProperty({ type: String })
  name!: string;

  @ApiProperty({ type: Number, description: 'Equal to voterCount: one person, one vote.' })
  totalWeightedVotes!: number;

  @ApiProperty({ type: Number })
  voterCount!: number;
}

export class VotingResultsResponseDto {
  @ApiProperty({
    type: () => [PrizeTallyRowResponseDto],
    description: 'Most votes first; a tie goes to the prize listed first.',
  })
  results!: PrizeTallyRowResponseDto[];

  @ApiProperty({ type: Number })
  totalVoters!: number;

  @ApiProperty({
    type: Number,
    description:
      'Players with the season minimum: counted when voting opened, refreshed hourly, and every voter.',
  })
  totalEligible!: number;
}

export class VotingStatsResponseDto extends VotingResultsResponseDto {
  @ApiProperty({ type: Number })
  participationRate!: number;
}

export class VotingWinnerRowResponseDto {
  @ApiProperty({ type: String })
  userId!: string;

  @ApiProperty({ type: String })
  firstName!: string;

  @ApiProperty({ type: String })
  lastName!: string;

  @ApiProperty({ type: String })
  email!: string;

  @ApiProperty({ type: Number })
  rank!: number;

  @ApiProperty({ type: Number })
  pointsSnapshot!: number;

  @ApiProperty({ type: Boolean })
  hasClaimed!: boolean;

  @ApiProperty({ type: String, nullable: true })
  claimStatus!: string | null;

  @ApiProperty({ type: String, nullable: true })
  voucherCode!: string | null;

  @ApiProperty({ type: String, nullable: true })
  establishmentName!: string | null;
}

/** `POST /voting/admin/prize-images`: where the uploaded prize picture now lives. */
export class PrizeImageUploadResponseDto {
  @ApiProperty({
    type: String,
    description:
      'The public URL of the stored picture in our storage, to send as a prize `imageUrl`.',
    example:
      'https://<project>.supabase.co/storage/v1/object/public/uploads/prizes/phone_1767945302733_b1cac63c.webp',
  })
  url!: string;
}

/** `GET /voting/admin/prize-images/settings`: what the admin form needs to know about prize pictures. */
export class PrizeImageSettingsResponseDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The start of every public URL of our storage (a prize picture link that is ours begins with it), or null while storage is not configured. The season write holds the exact rule.',
    example: 'https://<project>.supabase.co/storage/v1/object/public/uploads/',
  })
  storagePrefix!: string | null;

  @ApiProperty({
    type: Number,
    description: 'The largest picture the upload accepts, in MB.',
    example: 10,
  })
  maxUploadMb!: number;
}
