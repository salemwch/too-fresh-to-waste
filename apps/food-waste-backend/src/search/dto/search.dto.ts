import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type, Transform } from 'class-transformer';
import {
  IsString,
  IsOptional,
  IsNumber,
  IsArray,
  IsBoolean,
  ValidateNested,
  Min,
  Max,
} from 'class-validator';
import { LATITUDE, LONGITUDE } from '../../common/constants/coordinates.constant';
import { SEARCH_RADIUS_METERS } from '../../geolocation/constants/search-bounds.constant';

export class LocationDto {
  @ApiProperty({ example: 2.3522, description: 'Longitude coordinate' })
  @IsNumber()
  @Min(LONGITUDE.min)
  @Max(LONGITUDE.max)
  longitude!: number;

  @ApiProperty({ example: 48.8566, description: 'Latitude coordinate' })
  @IsNumber()
  @Min(LATITUDE.min)
  @Max(LATITUDE.max)
  latitude!: number;

  @ApiPropertyOptional({
    example: 5000,
    description: 'Search radius in meters',
    minimum: SEARCH_RADIUS_METERS.min,
    maximum: SEARCH_RADIUS_METERS.max,
  })
  @IsOptional()
  @IsNumber()
  @Min(SEARCH_RADIUS_METERS.min)
  @Max(SEARCH_RADIUS_METERS.max)
  radius?: number;

  @ApiPropertyOptional({ example: 50, description: 'Location accuracy in meters' })
  @IsOptional()
  @IsNumber()
  accuracy?: number;

  @ApiPropertyOptional({ enum: ['gps', 'ip', 'manual'], description: 'Location source' })
  @IsOptional()
  @IsString()
  source?: 'gps' | 'ip' | 'manual';
}

export class SuggestionDto {
  @ApiProperty({
    example: 'bake',
    description: 'Partial query for suggestions',
    maxLength: 100,
  })
  @IsString()
  @Transform(({ value }: { value: string }) => value.trim())
  query!: string;

  @ApiPropertyOptional({
    example: 10,
    description: 'Maximum number of suggestions',
    minimum: 1,
    maximum: 50,
    default: 10,
  })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiPropertyOptional({
    example: ['query', 'category', 'establishment'],
    description: 'Types of suggestions to include',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  types?: string[];

  @ApiPropertyOptional({
    description: 'User location for location-based suggestions',
    type: LocationDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocationDto)
  location?: LocationDto;

  @ApiPropertyOptional({
    description: 'Include trending suggestions',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  includeTrending?: boolean;

  @ApiPropertyOptional({
    description: 'Include personalized suggestions (requires authentication)',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  includePersonalized?: boolean;
}
