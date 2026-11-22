import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsMongoId,
  ValidateIf,
  IsString,
  IsOptional,
  IsEnum,
  IsObject,
  IsArray,
  ValidateNested,
  IsNumber,
  IsDateString,
} from 'class-validator';

import {
  NotificationType,
  NotificationPriority,
  NotificationTrigger,
} from '../types/notification.types';
import { MAX_SEND_RECIPIENTS } from '../utils/recipient-requests.util';

class RecurringScheduleDto {
  @ApiProperty({ enum: ['daily', 'weekly', 'monthly'] })
  @IsEnum(['daily', 'weekly', 'monthly'])
  frequency!: 'daily' | 'weekly' | 'monthly';

  @ApiPropertyOptional({ description: 'When to stop recurring (ISO date string)' })
  @IsOptional()
  @IsDateString()
  endDate?: string;
}

class NotificationPayloadDto {
  @ApiProperty({ description: 'Notification title' })
  @IsString()
  title!: string;

  @ApiProperty({ description: 'Notification body/message' })
  @IsString()
  body!: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'Additional data to include with notification',
  })
  @IsOptional()
  @IsObject()
  data?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Image URL for notification' })
  @IsOptional()
  @IsString()
  image?: string;

  @ApiPropertyOptional({ description: 'Sound for notification' })
  @IsOptional()
  @IsString()
  sound?: string;

  @ApiPropertyOptional({ description: 'Badge count for push notifications' })
  @IsOptional()
  @IsNumber()
  badge?: number;

  @ApiPropertyOptional({ description: 'Action URL when notification is clicked' })
  @IsOptional()
  @IsString()
  clickAction?: string;
}

class NotificationTargetDto {
  @ApiPropertyOptional({ description: 'Single user ID to target' })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiPropertyOptional({
    description: `Several users: one send each, each through that user's preferences (at most ${MAX_SEND_RECIPIENTS})`,
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SEND_RECIPIENTS)
  @IsMongoId({ each: true })
  userIds?: string[];

  @ApiPropertyOptional({ description: 'Establishment ID to target' })
  @IsOptional()
  @IsString()
  establishmentId?: string;
}

class NotificationScheduleDto {
  @ApiPropertyOptional({ description: 'When to send the notification (ISO date string)' })
  @IsOptional()
  @IsDateString()
  sendAt?: string;

  @ApiPropertyOptional({ description: 'Timezone for scheduling' })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({
    description: 'Recurring notification settings',
    type: 'object',
    properties: {
      frequency: { type: 'string', enum: ['daily', 'weekly', 'monthly'] },
      endDate: { type: 'string', format: 'date-time' },
    },
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => RecurringScheduleDto)
  recurring?: RecurringScheduleDto;
}

export class SendNotificationDto {
  @ApiProperty({ enum: NotificationType, description: 'Type of notification to send' })
  @IsEnum(NotificationType)
  type!: NotificationType;

  @ApiProperty({ enum: NotificationTrigger, description: 'What triggered this notification' })
  @IsEnum(NotificationTrigger)
  trigger!: NotificationTrigger;

  @ApiProperty({ description: 'Target recipients', type: NotificationTargetDto })
  @IsObject()
  @ValidateNested()
  @Type(() => NotificationTargetDto)
  target!: NotificationTargetDto;

  @ApiProperty({ description: 'Notification content', type: NotificationPayloadDto })
  @IsObject()
  @ValidateNested()
  @Type(() => NotificationPayloadDto)
  payload!: NotificationPayloadDto;

  @ApiPropertyOptional({ enum: NotificationPriority, description: 'Notification priority' })
  @IsOptional()
  @IsEnum(NotificationPriority)
  priority?: NotificationPriority;

  @ApiPropertyOptional({ description: 'Scheduling options', type: NotificationScheduleDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => NotificationScheduleDto)
  schedule?: NotificationScheduleDto;

  @ApiPropertyOptional({ description: 'Template ID to use for this notification' })
  @IsOptional()
  @IsString()
  templateId?: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'Variables for template rendering',
  })
  @IsOptional()
  @IsObject()
  templateVariables?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'Additional metadata',
  })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

/** Absent is allowed; null is not (a send cannot go without these). */
const presentOrAbsent = ValidateIf((_object: object, value: unknown) => value !== undefined);

/**
 * What a trigger send may override: any field of a send, each optional,
 * validated alike. The type, target and payload may be left out but never set
 * to null, which the send could not go without.
 */
export class SendNotificationOverridesDto extends PartialType(SendNotificationDto) {
  @ApiPropertyOptional({ enum: NotificationType })
  @presentOrAbsent
  @IsEnum(NotificationType)
  override type?: NotificationType;

  @ApiPropertyOptional({ type: NotificationTargetDto })
  @presentOrAbsent
  @IsObject()
  @ValidateNested()
  @Type(() => NotificationTargetDto)
  override target?: NotificationTargetDto;

  @ApiPropertyOptional({ type: NotificationPayloadDto })
  @presentOrAbsent
  @IsObject()
  @ValidateNested()
  @Type(() => NotificationPayloadDto)
  override payload?: NotificationPayloadDto;
}

/** `POST notifications/trigger/:trigger`: the context its templates are rendered with. */
export class TriggerNotificationDto {
  @ApiPropertyOptional({ description: 'The user the templates are sent to' })
  @IsOptional()
  @IsMongoId()
  userId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  establishmentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  orderId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  offerId?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  variables?: Record<string, unknown>;

  @ApiPropertyOptional({ type: () => SendNotificationOverridesDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SendNotificationOverridesDto)
  overrides?: SendNotificationOverridesDto;
}
