import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, Matches, MaxLength } from 'class-validator';

import {
  CONSENT_CLIENT_SOURCES,
  CONSENT_DECISIONS,
  CONSENT_TEXT_VERSION_PATTERN,
  type ConsentClientSource,
  type ConsentDecision,
  PUSH_CONSENT_STATUSES,
  type PushConsentStatus,
} from '../consent/favorite-back-consent';

export class UpdateFavoriteBackConsentDto {
  @ApiProperty({
    description: 'The answer: yes, no, or not now (asks again in 30 days)',
    enum: [...CONSENT_DECISIONS],
    type: String,
  })
  @IsIn(CONSENT_DECISIONS)
  decision!: ConsentDecision;

  @ApiProperty({
    description: 'Where the answer was given',
    enum: [...CONSENT_CLIENT_SOURCES],
    type: String,
  })
  @IsIn(CONSENT_CLIENT_SOURCES)
  source!: ConsentClientSource;

  @ApiProperty({
    description: 'The version of the consent text the app showed',
    type: String,
    maxLength: 32,
    example: 'sheet-v1',
  })
  @IsString()
  @MaxLength(32)
  @Matches(CONSENT_TEXT_VERSION_PATTERN)
  textVersion!: string;
}

class FavoriteBackConsentViewDto {
  @ApiProperty({ enum: [...PUSH_CONSENT_STATUSES], type: String })
  status!: PushConsentStatus;

  @ApiProperty({ type: Boolean, description: 'The app may show the first-save sheet now' })
  promptEligible!: boolean;
}

export class ConsentsResponseDto {
  @ApiProperty({ type: () => FavoriteBackConsentViewDto })
  favoriteBack!: FavoriteBackConsentViewDto;
}
