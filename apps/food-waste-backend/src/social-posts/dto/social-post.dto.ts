import { SocialPostKind, SocialPostRefusalReason, SocialPostStatus } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

/**
 * A customer's post link for their latest bag. The link itself is checked by
 * the service (`parseSocialPostLink`), so its refusal carries a code the app
 * shows in the reader's language.
 */
export class SubmitSocialPostDto {
  @ApiProperty({ description: 'The order the post is about: the latest bag the customer received' })
  @IsMongoId()
  orderId!: string;

  @ApiProperty({ enum: SocialPostKind, enumName: 'SocialPostKind' })
  @IsEnum(SocialPostKind)
  kind!: SocialPostKind;

  @ApiProperty({
    description: 'The https link to the post',
    example: 'https://www.instagram.com/reel/C9x',
  })
  @IsString()
  url!: string;

  @ApiProperty({
    type: Boolean,
    description: 'The customer confirms the post is public and tags both pages',
  })
  @IsBoolean()
  tagsConfirmed!: boolean;
}

export class ApproveSocialPostDto {
  @ApiProperty({
    enum: SocialPostKind,
    enumName: 'SocialPostKind',
    description: 'What is approved: a video may be approved as a photo',
  })
  @IsEnum(SocialPostKind)
  kind!: SocialPostKind;
}

export class RefuseSocialPostDto {
  @ApiProperty({ enum: SocialPostRefusalReason, enumName: 'SocialPostRefusalReason' })
  @IsEnum(SocialPostRefusalReason)
  reason!: SocialPostRefusalReason;
}

export class SocialPostQueueQueryDto {
  @ApiPropertyOptional({ enum: SocialPostStatus, enumName: 'SocialPostStatus', default: 'pending' })
  @IsOptional()
  @IsEnum(SocialPostStatus)
  status?: SocialPostStatus;

  @ApiPropertyOptional({ type: Number, default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ type: Number, default: 20, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

// ── Responses ───────────────────────────────────────────────────────────────

export class SocialPostPointsDto {
  @ApiProperty({ type: Number, example: 30 })
  video!: number;

  @ApiProperty({ type: Number, example: 15 })
  photo!: number;

  @ApiProperty({ type: Number, example: 10, description: 'Rating the order in the app' })
  review!: number;
}

export class SocialPostClaimViewDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: SocialPostKind, enumName: 'SocialPostKind' }) kind!: SocialPostKind;
  @ApiProperty() url!: string;
  @ApiProperty({ enum: SocialPostStatus, enumName: 'SocialPostStatus' }) status!: SocialPostStatus;
  // OpenAPI 3.0: a nullable enum lists null among its values (inline, so the
  // named SocialPostKind schema keeps its own values).
  @ApiPropertyOptional({
    enum: [...Object.values(SocialPostKind), null],
    type: String,
    nullable: true,
  })
  approvedKind!: SocialPostKind | null;
  @ApiPropertyOptional({ type: Number, nullable: true }) pointsAwarded!: number | null;
  @ApiPropertyOptional({
    enum: [...Object.values(SocialPostRefusalReason), null],
    type: String,
    nullable: true,
  })
  refusalReason!: SocialPostRefusalReason | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  decidedAt!: string | null;
}

export class SocialPostBoxOrderDto {
  @ApiProperty() id!: string;
  @ApiProperty() orderNumber!: string;
  @ApiProperty() establishmentId!: string;
  @ApiProperty() establishmentName!: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the bag reached the customer',
  })
  receivedAt!: string;
}

/** The customer's link box: the latest bag they received, and what they sent for it. */
export class SocialPostBoxDto {
  @ApiPropertyOptional({ type: () => SocialPostBoxOrderDto, nullable: true })
  order!: SocialPostBoxOrderDto | null;

  @ApiProperty({
    type: Boolean,
    description: 'A link can be sent now: a bag, and no pending or approved link for it',
  })
  open!: boolean;

  @ApiPropertyOptional({ type: () => SocialPostClaimViewDto, nullable: true })
  claim!: SocialPostClaimViewDto | null;

  @ApiProperty({ type: () => SocialPostPointsDto })
  points!: SocialPostPointsDto;
}

/** One row of the moderation queue. */
export class SocialPostQueueItemDto extends SocialPostClaimViewDto {
  @ApiProperty() userId!: string;
  @ApiProperty() customerName!: string;
  @ApiProperty() orderId!: string;
  @ApiProperty() orderNumber!: string;
  @ApiProperty() establishmentName!: string;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  receivedAt!: string | null;
  @ApiProperty() platform!: string;
}

/** A page of the moderation queue, with the points each kind earns. */
export class SocialPostQueueDto {
  @ApiProperty({ type: () => [SocialPostQueueItemDto] })
  items!: SocialPostQueueItemDto[];

  @ApiProperty({ type: () => SocialPostPointsDto })
  points!: SocialPostPointsDto;
}
