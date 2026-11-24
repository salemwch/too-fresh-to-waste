import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

import type {
  HeroWall,
  HeroWallConsentInput,
  HeroWallConsentView,
  PublicHero,
} from '../services/hero-wall.service';

// =============================================================================
// REQUEST
// =============================================================================

/**
 * Both switches are sent every time, so a request always states the whole
 * consent and never depends on what was stored before. `showPhoto: true` with
 * `optedIn: false` is accepted and stored as `showPhoto: false`.
 */
export class UpdateHeroWallDto implements HeroWallConsentInput {
  @ApiProperty({
    description:
      'true = appear on the public Heroes Wall (first name, last initial, city, bags saved)',
  })
  @IsBoolean()
  optedIn!: boolean;

  @ApiProperty({
    description: 'true = also show the profile photo. Stored as false when optedIn is false',
  })
  @IsBoolean()
  showPhoto!: boolean;
}

// =============================================================================
// RESPONSES (documentation only). `implements` catches a field the service
// type gains or changes that the DTO lacks; a field added to a DTO alone still
// compiles, so keep them in step by hand.
// =============================================================================

export class HeroWallConsentDto implements HeroWallConsentView {
  @ApiProperty()
  optedIn!: boolean;

  @ApiProperty({ description: 'Always false while optedIn is false' })
  showPhoto!: boolean;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the user last turned the wall on; null while off',
  })
  optedInAt!: Date | null;
}

export class HeroWallConsentResponseDto {
  @ApiProperty()
  message!: string;

  @ApiProperty({ type: HeroWallConsentDto })
  data!: HeroWallConsentDto;
}

export class PublicHeroDto implements PublicHero {
  @ApiProperty({ description: '1-based, by bagsSaved desc then heroSince asc' })
  rank!: number;

  @ApiProperty({ example: 'Yassine B.', description: 'First name and last initial' })
  displayName!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'https only; null without photo consent',
  })
  photoUrl!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The shop city of most of their fulfilled orders',
  })
  city!: string | null;

  @ApiProperty()
  bagsSaved!: number;

  @ApiProperty({
    example: 21,
    description:
      'kg of CO2e avoided, one decimal: the stored impact of the lines of their fulfilled orders',
  })
  carbonAvoidedKg!: number;

  @ApiProperty({ example: '2026-10-15', description: 'YYYY-MM-DD (UTC)' })
  heroSince!: string;
}

export class HeroWallDto implements HeroWall {
  @ApiProperty({ type: [PublicHeroDto], description: 'At most 100' })
  heroes!: PublicHeroDto[];

  @ApiProperty({ description: 'Every eligible hero; may exceed heroes.length' })
  total!: number;
}

export class HeroWallResponseDto {
  @ApiProperty()
  message!: string;

  @ApiProperty({ type: HeroWallDto })
  data!: HeroWallDto;
}
