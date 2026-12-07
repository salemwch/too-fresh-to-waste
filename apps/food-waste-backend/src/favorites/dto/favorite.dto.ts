import type {
  AddFavoriteInput,
  UpdateFavoriteInput,
  FavoritesFilterInput,
  CreateFavoriteListInput,
  UpdateFavoriteListInput,
  AddToListInput,
  ShareListInput,
  RecommendationFiltersInput,
  TrendsFiltersInput,
} from '@foodwaste/shared';
import { ApiProperty, PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsOptional,
  IsIn,
  IsString,
  IsBoolean,
  IsEnum,
  IsArray,
  IsMongoId,
  IsNumber,
  Min,
  Max,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/**
 * The sorts the favourites list takes, as Mongoose sort strings (`-` is
 * newest first). `.sort()` reads a string as space-separated field names, so
 * only these exact values reach it.
 */
export const FAVORITE_SORT_KEYS = ['-addedAt', 'addedAt'] as const;

export type FavoriteSortKey = (typeof FAVORITE_SORT_KEYS)[number];

import { EstablishmentType } from '../../common/enums';
import { ListVisibility } from '../schemas/favorite-list.schema';
import { FavoriteType } from '../schemas/favorite.schema';
import { QueryBoolean } from '../../common/decorators/query-boolean.decorator';

/**
 * Optional, but never null. `@IsOptional()` skips the checks for `null` as
 * well as for an absent field, and the pipe does no conversion, so a null went
 * straight into the update: `{"isActive": null}` counted as turning the
 * favourite off (`null !== true`) and stored `isActive: null`, a null `tags`
 * broke the trends aggregation, a null `preferences` wiped them. The shared
 * schema (`UpdateFavoriteSchema`) never allows null either; leaving a field
 * out is how a client keeps it.
 */
function OptionalNotNull(): PropertyDecorator {
  return ValidateIf((_object: object, value: unknown) => value !== undefined);
}

class FavoritePreferenceDto {
  @ApiProperty({ type: Boolean, required: false, default: true })
  @OptionalNotNull()
  @IsBoolean()
  notifications?: boolean | undefined;

  @ApiProperty({ type: Boolean, required: false, default: true })
  @OptionalNotNull()
  @IsBoolean()
  emailAlerts?: boolean | undefined;

  @ApiProperty({ type: Boolean, required: false, default: true })
  @OptionalNotNull()
  @IsBoolean()
  pushNotifications?: boolean | undefined;

  @ApiProperty({ type: [String], required: false })
  @OptionalNotNull()
  @IsArray()
  @IsString({ each: true })
  preferredTimes?: string[] | undefined;

  @ApiProperty({ type: [Number], required: false })
  @OptionalNotNull()
  @IsArray()
  @IsNumber({}, { each: true })
  preferredDays?: number[] | undefined;

  @ApiProperty({ type: Number, required: false, default: 5 })
  @OptionalNotNull()
  @IsNumber()
  @Min(0)
  @Max(50)
  maxDistance?: number | undefined;
}

export class AddFavoriteDto implements AddFavoriteInput {
  @ApiProperty({ enum: FavoriteType })
  @IsEnum(FavoriteType)
  type!: FavoriteType;

  @ApiProperty()
  @IsMongoId()
  itemId!: string;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  itemName?: string | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  itemImage?: string | undefined;

  @ApiProperty({ type: FavoritePreferenceDto, required: false })
  @IsOptional()
  @ValidateNested()
  @Type(() => FavoritePreferenceDto)
  preferences?: FavoritePreferenceDto | undefined;

  @ApiProperty({ type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[] | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  notes?: string | undefined;
}

/**
 * `POST /favorites/toggle`. The four fields the mobile app sends
 * (`favoritesService.toggleFavorite`, also replayed by its offline queue),
 * validated as `POST /favorites` validates them; `itemName` and `itemImage`
 * are often absent, or null. Anything else is refused by the global pipe
 * (`forbidNonWhitelisted`).
 */
export class ToggleFavoriteDto extends PickType(AddFavoriteDto, [
  'type',
  'itemId',
  'itemName',
  'itemImage',
] as const) {}

/**
 * The most favourites one `POST /favorites/bulk/add` may carry. Each item is
 * its own transaction (a read, an existence check, the write, the offer's
 * count, the event), run one after another: 50 bounds a request to about 250
 * round trips, a couple of seconds on the API's 0.15 CPU, where an uncapped
 * array was as long as the JSON body limit allowed. No app calls the route
 * today; a client with more sends several requests.
 */
export const BULK_ADD_FAVORITES_MAX = 50;

/**
 * `POST /favorites/bulk/add`. The body on the wire is the array itself, as
 * it always was; `BulkAddFavoritesPipe` validates it as `{ items }`, so a
 * field error reads `items.1.type`.
 */
export class BulkAddFavoritesDto {
  @ApiProperty({ type: [AddFavoriteDto], maxItems: BULK_ADD_FAVORITES_MAX })
  @IsArray()
  @ArrayMaxSize(BULK_ADD_FAVORITES_MAX)
  @ValidateNested({ each: true })
  @Type(() => AddFavoriteDto)
  items!: AddFavoriteDto[];
}

export class UpdateFavoriteDto implements UpdateFavoriteInput {
  @ApiProperty({ type: FavoritePreferenceDto, required: false })
  @OptionalNotNull()
  @ValidateNested()
  @Type(() => FavoritePreferenceDto)
  preferences?: FavoritePreferenceDto | undefined;

  @ApiProperty({ type: [String], required: false })
  @OptionalNotNull()
  @IsArray()
  @IsString({ each: true })
  tags?: string[] | undefined;

  @ApiProperty({ type: String, required: false })
  @OptionalNotNull()
  @IsString()
  notes?: string | undefined;

  @ApiProperty({ type: Boolean, required: false })
  @OptionalNotNull()
  @IsBoolean()
  isActive?: boolean | undefined;
}

export class FavoritesFilterDto implements FavoritesFilterInput {
  @ApiProperty({ enum: FavoriteType, required: false })
  @IsOptional()
  @IsEnum(FavoriteType)
  type?: FavoriteType | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  tag?: string | undefined;

  @ApiProperty({ type: Boolean, required: false, default: true })
  @IsOptional()
  @QueryBoolean()
  isActive?: boolean | undefined;

  @ApiProperty({ required: false, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page!: number;

  @ApiProperty({ required: false, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(100)
  limit!: number;

  @ApiProperty({ required: false, enum: FAVORITE_SORT_KEYS, default: '-addedAt' })
  @IsOptional()
  @IsIn(FAVORITE_SORT_KEYS)
  sortBy!: FavoriteSortKey;

  @ApiProperty({
    enum: EstablishmentType,
    required: false,
    description: 'Filter by establishment type (e.g., restaurant, bakery)',
  })
  @IsOptional()
  @IsEnum(EstablishmentType)
  establishmentType?: EstablishmentType | undefined;
}

export class CreateFavoriteListDto implements CreateFavoriteListInput {
  @ApiProperty()
  @IsString()
  name!: string;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  description?: string | undefined;

  @ApiProperty({ enum: ListVisibility, required: false, default: ListVisibility.PRIVATE })
  @IsOptional()
  @IsEnum(ListVisibility)
  visibility!: ListVisibility;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  iconEmoji?: string | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  coverImage?: string | undefined;

  @ApiProperty({ type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[] | undefined;
}

export class UpdateFavoriteListDto implements UpdateFavoriteListInput {
  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  name?: string | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  description?: string | undefined;

  @ApiProperty({ enum: ListVisibility, required: false })
  @IsOptional()
  @IsEnum(ListVisibility)
  visibility?: ListVisibility | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  iconEmoji?: string | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  coverImage?: string | undefined;

  @ApiProperty({ type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[] | undefined;

  @ApiProperty({ type: Boolean, required: false })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean | undefined;
}

export class AddToListDto implements AddToListInput {
  @ApiProperty()
  @IsMongoId()
  itemId!: string;

  @ApiProperty()
  @IsString()
  type!: string;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  notes?: string | undefined;

  @ApiProperty({ type: Number, required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  position?: number | undefined;
}

export class ShareListDto implements ShareListInput {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsMongoId({ each: true })
  userIds!: string[];

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  message?: string | undefined;
}

/**
 * `GET /favorites/check/:type/:itemId`. A saved item also carries the
 * favourite's id and whether its push alerts are on, so a screen can mute one
 * favourite (`PUT /favorites/:id { preferences: { pushNotifications } }`)
 * without another read. An item not saved answers `{ isFavorite: false }` alone.
 */
export class FavoriteCheckResponseDto {
  @ApiProperty({ type: Boolean })
  isFavorite!: boolean;

  @ApiProperty({
    type: String,
    required: false,
    description: 'The favourite id, only when isFavorite is true',
  })
  favoriteId?: string | undefined;

  @ApiProperty({
    type: Boolean,
    required: false,
    description: 'Push alerts for this favourite (true when never set), only when isFavorite',
  })
  pushNotifications?: boolean | undefined;
}

export class FavoriteStatsDto {
  @ApiProperty()
  totalFavorites!: number;

  @ApiProperty()
  favoriteEstablishments!: number;

  @ApiProperty()
  favoriteOffers!: number;

  @ApiProperty()
  favoriteCategories!: number;

  @ApiProperty()
  totalLists!: number;

  @ApiProperty()
  activeLists!: number;

  @ApiProperty()
  sharedLists!: number;

  @ApiProperty()
  totalNotifications!: number;

  @ApiProperty()
  recentActivity!: number;
}

export class RecommendationDto {
  @ApiProperty()
  itemId!: string;

  @ApiProperty({ enum: FavoriteType })
  type!: FavoriteType;

  @ApiProperty()
  itemName!: string;

  @ApiProperty({ required: false })
  itemImage?: string;

  @ApiProperty()
  score!: number;

  @ApiProperty()
  reason!: string;

  @ApiProperty()
  category!: string;

  @ApiProperty({ type: [String] })
  tags!: string[];

  @ApiProperty({ required: false })
  rating?: number;

  @ApiProperty({ required: false })
  distance?: number;

  @ApiProperty({ required: false })
  price?: number;

  @ApiProperty()
  similarityScore!: number;
}

export class RecommendationsResponseDto {
  @ApiProperty({ type: [RecommendationDto] })
  recommendations!: RecommendationDto[];

  @ApiProperty()
  totalRecommendations!: number;

  @ApiProperty()
  algorithm!: string;

  @ApiProperty()
  basedOnFavoritesCount!: number;

  @ApiProperty()
  generatedAt!: Date;

  @ApiProperty()
  confidence!: number;
}

export class TrendItemDto {
  @ApiProperty()
  itemId!: string;

  @ApiProperty({ enum: FavoriteType })
  type!: FavoriteType;

  @ApiProperty()
  itemName!: string;

  @ApiProperty({ required: false })
  itemImage?: string;

  @ApiProperty()
  favoriteCount!: number;

  @ApiProperty()
  growthRate!: number;

  @ApiProperty()
  rank!: number;

  @ApiProperty({ type: [String] })
  popularTags!: string[];

  @ApiProperty({ required: false })
  averageRating?: number;

  @ApiProperty()
  trendScore!: number;
}

export class TrendsResponseDto {
  @ApiProperty({ type: [TrendItemDto] })
  trends!: TrendItemDto[];

  @ApiProperty()
  period!: string;

  @ApiProperty()
  totalTrends!: number;

  @ApiProperty()
  generatedAt!: Date;

  @ApiProperty({ description: 'First instant of the period (inclusive)' })
  periodStartDate!: Date;

  @ApiProperty({
    description:
      'First instant after the period (exclusive): the next Tunis midnight for `day`, ' +
      'the time of the request otherwise',
  })
  periodEndDate!: Date;
}

export class RecommendationFiltersDto implements RecommendationFiltersInput {
  @ApiProperty({ required: false, default: 10 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(50)
  limit!: number;

  @ApiProperty({ enum: FavoriteType, required: false })
  @IsOptional()
  @IsEnum(FavoriteType)
  type?: FavoriteType | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  category?: string | undefined;

  @ApiProperty({ type: Number, required: false, default: 10 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  maxDistance?: number | undefined;

  @ApiProperty({ type: Number, required: false, default: 0.5 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  minConfidence?: number | undefined;
}

export class TrendsFiltersDto implements TrendsFiltersInput {
  @ApiProperty({
    required: false,
    default: 'week',
    enum: ['day', 'week', 'month', 'quarter', 'year'],
  })
  @IsOptional()
  @IsEnum(['day', 'week', 'month', 'quarter', 'year'])
  period!: 'day' | 'week' | 'month' | 'quarter' | 'year';

  @ApiProperty({ required: false, default: 20 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  limit!: number;

  @ApiProperty({ enum: FavoriteType, required: false })
  @IsOptional()
  @IsEnum(FavoriteType)
  type?: FavoriteType | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  category?: string | undefined;

  @ApiProperty({ type: Number, required: false, default: 5 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  minFavoriteCount?: number | undefined;
}

/**
 * Preferences as stored: every field is filled in by the schema defaults, so a
 * response always carries all of them (the request DTO's are optional).
 */
export class FavoritePreferencesResponseDto {
  @ApiProperty({ type: Boolean })
  notifications!: boolean;

  @ApiProperty({ type: Boolean })
  emailAlerts!: boolean;

  @ApiProperty({ type: Boolean })
  pushNotifications!: boolean;

  @ApiProperty({ type: [String] })
  preferredTimes!: string[];

  @ApiProperty({ type: [Number] })
  preferredDays!: number[];

  @ApiProperty({ type: Number })
  maxDistance!: number;
}

/**
 * A saved favourite as `POST /favorites`, `PUT /favorites/:id` and
 * `POST /favorites/bulk/add` send it: the stored row, ids as strings.
 */
export class FavoriteResponseDto {
  @ApiProperty({ type: String })
  _id!: string;

  @ApiProperty({ type: String })
  userId!: string;

  @ApiProperty({ enum: FavoriteType })
  type!: FavoriteType;

  @ApiProperty({ type: String })
  itemId!: string;

  @ApiProperty({ type: String, required: false })
  itemName?: string | undefined;

  @ApiProperty({ type: String, required: false })
  itemImage?: string | undefined;

  @ApiProperty({ type: () => FavoritePreferencesResponseDto })
  preferences!: FavoritePreferencesResponseDto;

  @ApiProperty({ type: String, format: 'date-time' })
  addedAt!: string;

  @ApiProperty({ type: String, format: 'date-time', required: false })
  lastNotified?: string | undefined;

  @ApiProperty({ type: Number })
  notificationCount!: number;

  @ApiProperty({ type: Number })
  interactionCount!: number;

  @ApiProperty({ type: String, format: 'date-time', required: false })
  lastInteraction?: string | undefined;

  @ApiProperty({ type: Boolean })
  isActive!: boolean;

  @ApiProperty({ type: [String] })
  tags!: string[];

  @ApiProperty({ type: String, required: false })
  notes?: string | undefined;

  @ApiProperty({ type: String, format: 'date-time', required: false })
  createdAt?: string | undefined;

  @ApiProperty({ type: String, format: 'date-time', required: false })
  updatedAt?: string | undefined;
}

export class BulkAddFavoriteResultDto {
  @ApiProperty({ type: Boolean })
  success!: boolean;

  @ApiProperty({ type: () => FavoriteResponseDto, required: false })
  favorite?: FavoriteResponseDto | undefined;

  @ApiProperty({ type: String, required: false, description: 'Why the item was not saved' })
  error?: string | undefined;

  @ApiProperty({ type: () => AddFavoriteDto, required: false, description: 'The item not saved' })
  item?: AddFavoriteDto | undefined;
}

export class BulkAddFavoritesResponseDto {
  @ApiProperty({ type: Number })
  totalProcessed!: number;

  @ApiProperty({ type: Number })
  successful!: number;

  @ApiProperty({ type: Number })
  failed!: number;

  @ApiProperty({ type: [BulkAddFavoriteResultDto] })
  results!: BulkAddFavoriteResultDto[];
}
