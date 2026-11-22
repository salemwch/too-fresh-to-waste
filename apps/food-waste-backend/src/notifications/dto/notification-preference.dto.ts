import { ApiExtraModels, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsObject,
  IsArray,
  ValidateNested,
  IsNumber,
  MaxLength,
  Min,
  Max,
  ValidateBy,
} from 'class-validator';
import { isRecord } from '../../common/utils/is-record.util';
import { isSettableChannel } from '../preferences/send-preference';
import {
  DEVICE_OS_PERMISSIONS,
  type DeviceOsPermission,
  OFFERS_CHANNEL_STATES,
  type OffersChannelState,
} from '../utils/push-device-result.util';

class ChannelPreferencesDto {
  @ApiPropertyOptional({ description: 'Enable push notifications for this channel' })
  @IsBoolean()
  push?: boolean;

  @ApiPropertyOptional({ description: 'Enable email notifications for this channel' })
  @IsBoolean()
  email?: boolean;

  @ApiPropertyOptional({ description: 'Enable SMS notifications for this channel' })
  @IsBoolean()
  sms?: boolean;
}

const SWITCH_KEYS: ReadonlySet<string> = new Set(['push', 'email', 'sms']);

/**
 * `channels` of a PATCH: each key a category a person can switch (not
 * `security`, owner 2026-11-22), each value one to three of push / email /
 * sms as booleans and nothing else. The service merges an entry over what is
 * stored, so one switch may be sent alone.
 */
export function isChannelSwitchesMap(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return Object.entries(value).every(([channel, switches]) => {
    if (!isSettableChannel(channel) || !isRecord(switches)) {
      return false;
    }
    const entries = Object.entries(switches);
    return (
      entries.length > 0 &&
      entries.every(([key, on]) => SWITCH_KEYS.has(key) && typeof on === 'boolean')
    );
  });
}

class QuietHoursDto {
  @ApiProperty({ description: 'Enable quiet hours' })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ description: 'Start time in HH:MM format (24h)' })
  @IsString()
  startTime!: string;

  @ApiProperty({ description: 'End time in HH:MM format (24h)' })
  @IsString()
  endTime!: string;

  @ApiProperty({ description: 'Timezone for quiet hours' })
  @IsString()
  timezone!: string;
}

class SavedLocationDto {
  @ApiProperty({ description: 'Location name/label' })
  @IsString()
  name!: string;

  @ApiProperty({ description: 'Latitude coordinate' })
  @IsNumber()
  latitude!: number;

  @ApiProperty({ description: 'Longitude coordinate' })
  @IsNumber()
  longitude!: number;

  @ApiProperty({ description: 'Notification radius in kilometers' })
  @IsNumber()
  @Min(1)
  @Max(50)
  radius!: number;
}

class LocationPreferencesDto {
  @ApiProperty({ description: 'Default radius for nearby offers in kilometers' })
  @IsNumber()
  @Min(1)
  @Max(100)
  radius!: number;

  @ApiProperty({ description: 'Enable notifications for nearby offers' })
  @IsBoolean()
  enableNearbyOffers!: boolean;

  @ApiProperty({ description: 'Saved locations for notifications', type: [SavedLocationDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SavedLocationDto)
  savedLocations!: SavedLocationDto[];
}

@ApiExtraModels(ChannelPreferencesDto)
export class UpdateNotificationPreferencesDto {
  @ApiPropertyOptional({
    description: 'Channel-specific notification preferences',
    type: 'object',
    additionalProperties: { $ref: '#/components/schemas/ChannelPreferencesDto' },
  })
  @IsOptional()
  @IsObject()
  @ValidateBy(
    { name: 'isChannelSwitchesMap', validator: { validate: isChannelSwitchesMap } },
    { message: 'VALIDATION_FORMAT' },
  )
  channels?: Record<string, ChannelPreferencesDto>;

  @ApiPropertyOptional({ description: 'Global push notification toggle' })
  @IsOptional()
  @IsBoolean()
  globalPushEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Global email notification toggle' })
  @IsOptional()
  @IsBoolean()
  globalEmailEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Global SMS notification toggle' })
  @IsOptional()
  @IsBoolean()
  globalSmsEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Quiet hours settings', type: QuietHoursDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => QuietHoursDto)
  quietHours?: QuietHoursDto;

  @ApiPropertyOptional({ description: "User's preferred language code" })
  @IsOptional()
  @IsString()
  language?: string;

  @ApiPropertyOptional({ description: "User's timezone" })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({
    description: 'Location-based notification preferences',
    type: LocationPreferencesDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocationPreferencesDto)
  locationPreferences?: LocationPreferencesDto;
}

export class AddDeviceTokenDto {
  @ApiProperty({ description: 'FCM device token for push notifications' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096) // it drives an updateMany across accounts (a token belongs to its latest owner)
  deviceToken!: string;

  @ApiPropertyOptional({ description: 'Device platform (ios, android, web)' })
  @IsOptional()
  @IsString()
  platform?: string;

  @ApiPropertyOptional({ description: 'Device name/identifier' })
  @IsOptional()
  @IsString()
  deviceName?: string;

  @ApiPropertyOptional({
    description:
      "The phone notification permission for this app: granted or denied (on Android below 13, from the app's notification setting), or unknown (an old app, or a phone without notification support)",
    enum: [...DEVICE_OS_PERMISSIONS],
    type: String,
  })
  @IsOptional()
  @IsIn(DEVICE_OS_PERMISSIONS)
  osPermission?: DeviceOsPermission;

  @ApiPropertyOptional({
    description:
      'Android only (iOS sends none): the Offers notification channel on this phone, stored only from an Android phone (platform android, or no known platform on a device stored as android). disabled when the channel or its group is off (the whole app off is osPermission denied; Low and Min importance still show, so they are enabled); unknown when the channel does not exist on the phone yet (a failed read sends no value); unsupported below Android 8 (no channels)',
    enum: [...OFFERS_CHANNEL_STATES],
    type: String,
  })
  @IsOptional()
  @IsIn(OFFERS_CHANNEL_STATES)
  offersChannel?: OffersChannelState;
}

export class RemoveDeviceTokenDto {
  @ApiProperty({ description: 'FCM device token to remove' })
  @IsString()
  deviceToken!: string;
}

/** What registering or removing a device token answers. */
export class DeviceTokenResponseDto {
  @ApiProperty({ type: Boolean })
  success!: boolean;
}
