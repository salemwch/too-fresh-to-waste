import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import { SORT_ORDERS, type SortOrder } from '../../common/constants/sort-order.constant';
import { QueryBoolean } from '../../common/decorators/query-boolean.decorator';
import {
  LogCategory,
  LogLevel,
  MODERATION_LOG_SORT_KEYS,
  type ModerationLogSortKey,
} from '../schemas/moderation-log.schema';

/** How many tags one filter may name, and how long each may be. */
export const MODERATION_LOG_TAG_FILTER_MAX = 20;
export const MODERATION_LOG_TAG_MAX_LENGTH = 100;

/**
 * `?tags=a` arrives as a string and `?tags=a&tags=b` as a list: both become a
 * list. A list stays as it is, so a second pass gives the same answer.
 */
const toList = ({ value }: TransformFnParams): unknown =>
  typeof value === 'string' ? [value] : value;

/**
 * `GET /moderation/logs` filters. Every key the route accepts is declared
 * here, because the global pipe refuses any undeclared one (it refused every
 * filter while this class had no decorators).
 *
 * `page`, `limit`, `startDate` and `endDate` are read and checked by the
 * route's `@PageQuery()`, `@LimitQuery()` and `@IsoDateQuery()` parameters,
 * the same rules every other route uses; they are listed here only so the
 * whitelist lets them through.
 */
export class ModerationLogQueryDto {
  @ApiPropertyOptional({ enum: LogLevel })
  @IsOptional()
  @IsEnum(LogLevel)
  level?: LogLevel;

  @ApiPropertyOptional({ enum: LogCategory })
  @IsOptional()
  @IsEnum(LogCategory)
  category?: LogCategory;

  @ApiPropertyOptional({ description: 'Who performed the action (user id)' })
  @IsOptional()
  @IsMongoId()
  performedBy?: string;

  @ApiPropertyOptional({ description: 'The target of the action (id)' })
  @IsOptional()
  @IsMongoId()
  targetId?: string;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @QueryBoolean()
  isAutomated?: boolean;

  @ApiPropertyOptional({ type: [String], description: 'Entries carrying any of these tags' })
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(MODERATION_LOG_TAG_FILTER_MAX)
  @IsString({ each: true })
  @MaxLength(MODERATION_LOG_TAG_MAX_LENGTH, { each: true })
  tags?: string[];

  @ApiPropertyOptional({ enum: MODERATION_LOG_SORT_KEYS, default: 'createdAt' })
  @IsOptional()
  @IsIn(MODERATION_LOG_SORT_KEYS)
  sortBy?: ModerationLogSortKey;

  @ApiPropertyOptional({ enum: SORT_ORDERS, default: 'desc' })
  @IsOptional()
  @IsIn(SORT_ORDERS)
  sortOrder?: SortOrder;

  @Allow()
  page?: unknown;

  @Allow()
  limit?: unknown;

  @Allow()
  startDate?: unknown;

  @Allow()
  endDate?: unknown;
}
