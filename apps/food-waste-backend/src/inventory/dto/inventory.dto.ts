import type {
  CreateInventoryItemInput,
  UpdateInventoryItemInput,
  StockUpdateInput,
  ReserveStockInput,
  ReleaseStockInput,
  BulkUpdateStockInput,
  InventoryFiltersInput,
  AcknowledgeAlertInput,
} from '@foodwaste/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsOptional,
  IsIn,
  IsString,
  IsNumber,
  Min,
  Max,
  IsBoolean,
  IsEnum,
  IsArray,
  IsDateString,
  IsInt,
  IsMongoId,
} from 'class-validator';

/** The inventory list's sorts: a field name, `-` first for descending. */
export const INVENTORY_SORT_KEYS = [
  '-createdAt',
  'createdAt',
  'currentStock',
  '-currentStock',
  'expiryDate',
  '-expiryDate',
] as const;

export type InventorySortKey = (typeof INVENTORY_SORT_KEYS)[number];

import { InventoryStatus, StockUpdateReason } from '../schemas/inventory-item.schema';
import { QueryBoolean } from '../../common/decorators/query-boolean.decorator';

export class CreateInventoryItemDto implements CreateInventoryItemInput {
  @ApiProperty()
  @IsMongoId()
  offerId!: string;

  @ApiProperty()
  @IsMongoId()
  establishmentId!: string;

  @ApiProperty()
  @IsString()
  name!: string;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  description?: string | undefined;

  @ApiProperty()
  @IsNumber()
  @Min(0)
  initialStock!: number;

  @ApiProperty({ type: Number, required: false, default: 5 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  lowStockThreshold?: number | undefined;

  @ApiProperty()
  @IsDateString()
  expiryDate!: string;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  batchNumber?: string | undefined;

  @ApiProperty()
  @IsNumber()
  @Min(0)
  originalPrice!: number;

  @ApiProperty()
  @IsNumber()
  @Min(0)
  discountedPrice!: number;

  @ApiProperty({ type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  categories?: string[] | undefined;

  @ApiProperty({ type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[] | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  location?: string | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  storageConditions?: string | undefined;

  @ApiProperty({ type: Boolean, required: false, default: true })
  @IsOptional()
  @IsBoolean()
  autoUpdateStatus?: boolean | undefined;
}

export class UpdateInventoryItemDto implements UpdateInventoryItemInput {
  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  name?: string | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  description?: string | undefined;

  @ApiProperty({ type: Number, required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  currentStock?: number | undefined;

  @ApiProperty({ type: Number, required: false })
  @IsOptional()
  @IsNumber()
  @Min(1)
  lowStockThreshold?: number | undefined;

  @ApiProperty({ enum: InventoryStatus, required: false })
  @IsOptional()
  @IsEnum(InventoryStatus)
  status?: InventoryStatus | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsDateString()
  expiryDate?: string | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  batchNumber?: string | undefined;

  @ApiProperty({ type: Number, required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  originalPrice?: number | undefined;

  @ApiProperty({ type: Number, required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  discountedPrice?: number | undefined;

  @ApiProperty({ type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  categories?: string[] | undefined;

  @ApiProperty({ type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[] | undefined;

  @ApiProperty({ type: Boolean, required: false })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean | undefined;

  @ApiProperty({ type: Boolean, required: false })
  @IsOptional()
  @IsBoolean()
  autoUpdateStatus?: boolean | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  location?: string | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  storageConditions?: string | undefined;
}

export class StockUpdateDto implements StockUpdateInput {
  @ApiProperty()
  @IsNumber()
  quantity!: number;

  @ApiProperty({ enum: StockUpdateReason })
  @IsEnum(StockUpdateReason)
  reason!: StockUpdateReason;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  notes?: string | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsMongoId()
  orderId?: string | undefined;
}

export class ReserveStockDto implements ReserveStockInput {
  @ApiProperty()
  @IsNumber()
  @Min(1)
  quantity!: number;

  @ApiProperty()
  @IsMongoId()
  orderId!: string;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsDateString()
  expiresAt?: string | undefined;
}

export class ReleaseStockDto implements ReleaseStockInput {
  @ApiProperty()
  @IsNumber()
  @Min(1)
  quantity!: number;

  @ApiProperty({ enum: StockUpdateReason })
  @IsEnum(StockUpdateReason)
  reason!: StockUpdateReason;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  notes?: string | undefined;
}

/**
 * A sale taken out of the reservation: a whole number of units, at least one
 * (a negative or fractional quantity used to be written as is), for an order
 * that the service then holds to the item's establishment.
 */
export class ConfirmSaleDto {
  @ApiProperty({ type: Number, minimum: 1 })
  @IsInt()
  @Min(1)
  quantity!: number;

  @ApiProperty({ type: String })
  @IsMongoId()
  orderId!: string;
}

export class BulkUpdateStockDto implements BulkUpdateStockInput {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsMongoId({ each: true })
  inventoryItemIds!: string[];

  @ApiProperty()
  @IsNumber()
  quantity!: number;

  @ApiProperty({ enum: StockUpdateReason })
  @IsEnum(StockUpdateReason)
  reason!: StockUpdateReason;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  notes?: string | undefined;
}

export class InventoryFiltersDto implements InventoryFiltersInput {
  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsMongoId()
  establishmentId?: string | undefined;

  @ApiProperty({ enum: InventoryStatus, required: false })
  @IsOptional()
  @IsEnum(InventoryStatus)
  status?: InventoryStatus | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  category?: string | undefined;

  @ApiProperty({ type: Boolean, required: false })
  @IsOptional()
  @QueryBoolean()
  lowStock?: boolean | undefined;

  @ApiProperty({ type: Boolean, required: false })
  @IsOptional()
  @QueryBoolean()
  expiringSoon?: boolean | undefined;

  @ApiProperty({ type: Number, required: false })
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  @Min(1)
  expiringInDays?: number | undefined;

  @ApiProperty({ required: false, default: 1 })
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  @Min(1)
  page!: number;

  @ApiProperty({ required: false, default: 20 })
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  @Min(1)
  @Max(100)
  limit!: number;

  @ApiProperty({ required: false, enum: INVENTORY_SORT_KEYS, default: '-createdAt' })
  @IsOptional()
  @IsIn(INVENTORY_SORT_KEYS)
  sortBy!: InventorySortKey;
}

export class AcknowledgeAlertDto implements AcknowledgeAlertInput {
  @ApiProperty()
  @IsMongoId()
  alertId!: string;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  notes?: string | undefined;
}
