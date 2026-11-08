import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

/**
 * A Google place id: letters, digits, `-` and `_` (what Places API ids are
 * made of), at most 300 characters. Anything else never reaches Google, and
 * nothing in it can change the request path.
 */
export const GOOGLE_PLACE_ID_PATTERN = /^[A-Za-z0-9_-]{1,300}$/;

/** `GET /geolocation/place-phone?placeId=`. */
export class PlacePhoneQueryDto {
  @ApiProperty({
    type: String,
    description: 'Google place id, from the autocomplete results',
    example: 'ChIJZa7pLMDy4RIRkHFwgn4ruUc',
    pattern: GOOGLE_PLACE_ID_PATTERN.source,
  })
  @IsString()
  @Matches(GOOGLE_PLACE_ID_PATTERN)
  placeId!: string;
}

export class PlacePhoneResponseDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The phone the Google listing shows, E.164; null when it shows none',
    example: '+21671123456',
  })
  phoneNumber!: string | null;
}
