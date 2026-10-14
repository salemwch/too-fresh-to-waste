import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

import type { AdminBroadcastPayload } from '../services/notification-management.service';

const SEGMENTS = ['all', 'consumers', 'merchants'] as const;
const CHANNELS = ['push', 'in_app', 'both'] as const;

/**
 * The admin broadcast body. It was a TypeScript interface, which the global
 * ValidationPipe cannot see, so any channel (including 'email' and 'sms') and
 * any length reached the fan-out to every active user.
 */
export class AdminBroadcastDto implements AdminBroadcastPayload {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @ApiProperty({ maxLength: 2000 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  body!: string;

  @ApiProperty({ enum: SEGMENTS })
  @IsIn(SEGMENTS)
  targetSegment!: AdminBroadcastPayload['targetSegment'];

  @ApiProperty({ enum: CHANNELS })
  @IsIn(CHANNELS)
  channel!: AdminBroadcastPayload['channel'];
}
