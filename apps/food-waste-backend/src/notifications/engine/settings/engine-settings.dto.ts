import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDefined,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { HH_MM } from '../../../common/constants/time-of-day.constant';
import { NUMERIC_SETTING_BOUNDS as B } from './engine-settings';

class TypeSwitchDto {
  @ApiProperty({ type: Boolean })
  @IsBoolean()
  enabled!: boolean;
}

class EngineTypesDto {
  @ApiProperty({ type: () => TypeSwitchDto })
  // Each nested object is @IsDefined + @IsObject: @ValidateNested alone lets a missing one
  // through (400 field error, not a 500 from the service reading through undefined).
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => TypeSwitchDto)
  favorite_back!: TypeSwitchDto;

  @ApiPropertyOptional({
    type: () => TypeSwitchDto,
    description:
      'The price-reduced notice. Optional so an admin page built before it existed still saves; left out, the current switch is kept.',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => TypeSwitchDto)
  price_reduced?: TypeSwitchDto;
}

class EngineQuietHoursDto {
  @ApiProperty({ type: String, example: '22:00', description: 'Start, Tunis time, 20:00-23:59' })
  @Matches(HH_MM)
  start!: string;

  @ApiProperty({
    type: String,
    example: '08:00',
    description: 'End, Tunis time, 06:00-10:00; at least 8 hours in all',
  })
  @Matches(HH_MM)
  end!: string;
}

class EngineSettingsDto {
  @ApiProperty({ type: () => EngineTypesDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => EngineTypesDto)
  types!: EngineTypesDto;

  @ApiProperty({ type: () => EngineQuietHoursDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => EngineQuietHoursDto)
  quietHours!: EngineQuietHoursDto;

  @ApiProperty({
    type: Number,
    minimum: B.maxPromotionalPerDay.min,
    maximum: B.maxPromotionalPerDay.max,
  })
  @IsInt()
  @Min(B.maxPromotionalPerDay.min)
  @Max(B.maxPromotionalPerDay.max)
  maxPromotionalPerDay!: number;

  @ApiProperty({ type: Number, minimum: B.peoplePerBag.min, maximum: B.peoplePerBag.max })
  @IsInt()
  @Min(B.peoplePerBag.min)
  @Max(B.peoplePerBag.max)
  peoplePerBag!: number;

  @ApiProperty({
    type: Number,
    minimum: B.waveIntervalMinutes.min,
    maximum: B.waveIntervalMinutes.max,
  })
  @IsInt()
  @Min(B.waveIntervalMinutes.min)
  @Max(B.waveIntervalMinutes.max)
  waveIntervalMinutes!: number;

  @ApiProperty({ type: Number, minimum: B.maxWaves.min, maximum: B.maxWaves.max })
  @IsInt()
  @Min(B.maxWaves.min)
  @Max(B.maxWaves.max)
  maxWaves!: number;

  @ApiProperty({ type: Number, minimum: B.settleMinutes.min, maximum: B.settleMinutes.max })
  @IsInt()
  @Min(B.settleMinutes.min)
  @Max(B.settleMinutes.max)
  settleMinutes!: number;

  @ApiProperty({
    type: Number,
    minimum: B.minMinutesBeforePickupEnds.min,
    maximum: B.minMinutesBeforePickupEnds.max,
  })
  @IsInt()
  @Min(B.minMinutesBeforePickupEnds.min)
  @Max(B.minMinutesBeforePickupEnds.max)
  minMinutesBeforePickupEnds!: number;

  @ApiProperty({ type: Number, minimum: B.scarcityMaxLeft.min, maximum: B.scarcityMaxLeft.max })
  @IsInt()
  @Min(B.scarcityMaxLeft.min)
  @Max(B.scarcityMaxLeft.max)
  scarcityMaxLeft!: number;
}

class VersionedChangeDto {
  @ApiProperty({
    type: Number,
    description: 'The version this change was made on; another save since is a 409',
  })
  @IsInt()
  @Min(0)
  baseVersion!: number;

  @ApiProperty({ type: String, maxLength: 500 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class UpdateEngineSettingsDto extends VersionedChangeDto {
  @ApiProperty({ type: () => EngineSettingsDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => EngineSettingsDto)
  settings!: EngineSettingsDto;
}

export class UpdateEngineCopyDto extends VersionedChangeDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'The admin wording by locale: { en: { title, body, phrases: { stockPlenty } } }. A slot left out is the code default.',
  })
  @IsObject()
  copy!: Record<string, unknown>;
}

export class RollbackEngineSettingsDto extends VersionedChangeDto {}

export class PreviewCopyDto {
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'A draft to render instead of the stored wording',
  })
  @IsOptional()
  @IsObject()
  copy?: Record<string, unknown>;
}

export class EngineHistoryQueryDto {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class EngineSettingsResponseDto {
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: () => EngineSettingsDto }) settings!: EngineSettingsDto;
  @ApiProperty({ type: String, nullable: true }) createdBy!: string | null;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) createdAt!: string | null;
  @ApiProperty({ type: Number, nullable: true }) restoredFrom!: number | null;
}

export class EngineHistoryResponseDto {
  @ApiProperty({ type: () => [EngineSettingsResponseDto] }) versions!: EngineSettingsResponseDto[];
}

class CopySlotRuleDto {
  @ApiProperty({ type: String }) slot!: string;
  @ApiProperty({ type: [String] }) allowed!: string[];
  @ApiProperty({ type: [String] }) required!: string[];
  @ApiProperty({ type: Boolean }) urgency!: boolean;
}

class CopyLimitsDto {
  @ApiProperty({ type: Number }) title!: number;
  @ApiProperty({ type: Number }) body!: number;
  @ApiProperty({ type: Number }) lead!: number;
}

export class EngineCopyResponseDto {
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: 'object', additionalProperties: true }) defaults!: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true }) override!: Record<string, unknown>;
  @ApiProperty({ type: () => [CopySlotRuleDto] }) slots!: CopySlotRuleDto[];
  @ApiProperty({ type: () => CopyLimitsDto }) limits!: CopyLimitsDto;
}

class CopyViolationDto {
  @ApiProperty({ type: String }) field!: string;
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) params!: Record<string, unknown>;
  @ApiProperty({ type: String }) message!: string;
}

class PreviewFormDto {
  @ApiProperty({ type: String }) locale!: string;
  @ApiProperty({ type: [String] }) slots!: string[];
  @ApiProperty({ type: String }) title!: string;
  @ApiProperty({ type: String }) body!: string;
  @ApiProperty({ type: Number }) titleLength!: number;
  @ApiProperty({ type: Number }) bodyLength!: number;
  @ApiProperty({ type: [String], description: 'Guard rules this form breaks' })
  failures!: string[];
}

export class CopyPreviewResponseDto {
  @ApiProperty({ type: () => [PreviewFormDto] }) forms!: PreviewFormDto[];
  @ApiProperty({ type: () => [CopyViolationDto] }) violations!: CopyViolationDto[];
}

export class OfferCopyPreviewResponseDto extends CopyPreviewResponseDto {
  @ApiProperty({ type: Boolean }) sendableNow!: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'Why it could not be sent now' })
  reason!: string | null;
}
