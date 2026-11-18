import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import type {
  INotificationSettings,
  IPaymentSettings,
  IPlatformSettings,
  ISecuritySettings,
  ISystemConfig,
} from '../../common/interfaces/system-config.interface';

/**
 * The system configuration as the admin routes answer it
 * (`SystemConfigMapper.toInterface`), documented so `openapi.json` and the
 * HTTP specs can hold the answer to it. Response only: a save sends
 * `UpdateSystemConfigDto`, whose fields are the stored ones.
 */
class BusinessHoursResponseDto {
  @ApiProperty({ example: '08:00' })
  start!: string;

  @ApiProperty({ example: '22:00' })
  end!: string;

  @ApiProperty({ example: 'Europe/Paris' })
  timezone!: string;
}

class PlatformSettingsResponseDto implements IPlatformSettings {
  @ApiProperty({ type: Boolean })
  maintenanceMode!: boolean;

  @ApiProperty({ type: Boolean })
  allowNewRegistrations!: boolean;

  @ApiProperty({ type: Number })
  maxOrdersPerDay!: number;

  @ApiProperty({ example: 'EUR' })
  defaultCurrency!: string;

  @ApiProperty({ type: [String], example: ['en', 'fr'] })
  supportedLanguages!: string[];

  @ApiProperty({ type: () => BusinessHoursResponseDto })
  businessHours!: BusinessHoursResponseDto;
}

class QuietHoursResponseDto {
  @ApiProperty({ example: '22:00' })
  start!: string;

  @ApiProperty({ example: '08:00' })
  end!: string;
}

class NotificationSettingsResponseDto implements INotificationSettings {
  @ApiProperty({ type: Boolean })
  emailNotifications!: boolean;

  @ApiProperty({ type: Boolean })
  pushNotifications!: boolean;

  @ApiProperty({ type: Boolean })
  smsNotifications!: boolean;

  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  emailTemplates!: Record<string, string>;

  @ApiProperty({ type: Number })
  notificationRetryAttempts!: number;

  @ApiProperty({ type: () => QuietHoursResponseDto })
  quietHours!: QuietHoursResponseDto;
}

class SecuritySettingsResponseDto implements ISecuritySettings {
  @ApiProperty({ type: Number })
  passwordMinLength!: number;

  @ApiProperty({ type: Boolean })
  passwordRequireNumbers!: boolean;

  @ApiProperty({ type: Boolean })
  passwordRequireSymbols!: boolean;

  @ApiProperty({ type: Number })
  sessionTimeoutMinutes!: number;

  @ApiProperty({ type: Number })
  maxLoginAttempts!: number;

  @ApiProperty({ type: Number })
  lockoutDurationMinutes!: number;

  @ApiProperty({ type: Boolean })
  requireTwoFactor!: boolean;

  @ApiProperty({ type: [String], example: ['jpg', 'png', 'pdf'] })
  allowedFileTypes!: string[];

  @ApiProperty({ type: Number, description: 'Bytes' })
  maxFileSize!: number;
}

class PaymentSettingsResponseDto implements IPaymentSettings {
  @ApiProperty({ type: Boolean })
  stripeEnabled!: boolean;

  @ApiProperty({ type: Boolean })
  paypalEnabled!: boolean;

  @ApiProperty({ type: Boolean })
  applePay!: boolean;

  @ApiProperty({ type: Boolean })
  googlePay!: boolean;

  @ApiProperty({ type: Number })
  minimumOrderAmount!: number;

  @ApiProperty({ type: Number })
  processingFeePercentage!: number;

  @ApiProperty({ type: Number })
  refundProcessingDays!: number;

  @ApiProperty({ type: Boolean })
  autoRefundEnabled!: boolean;
}

export class SystemConfigResponseDto implements ISystemConfig {
  @ApiProperty({
    description: 'Before the first save, the defaults carry an id that nothing stores',
  })
  id!: string;

  @ApiProperty({ example: '1.0.0' })
  version!: string;

  @ApiProperty({ type: Boolean })
  isActive!: boolean;

  @ApiProperty({ type: () => PlatformSettingsResponseDto })
  platformSettings!: PlatformSettingsResponseDto;

  @ApiProperty({ type: () => NotificationSettingsResponseDto })
  notificationSettings!: NotificationSettingsResponseDto;

  @ApiProperty({ type: () => SecuritySettingsResponseDto })
  securitySettings!: SecuritySettingsResponseDto;

  @ApiProperty({ type: () => PaymentSettingsResponseDto })
  paymentSettings!: PaymentSettingsResponseDto;

  @ApiPropertyOptional({ type: String })
  description?: string;

  @ApiProperty({ description: 'Who saved this version' })
  createdBy!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}
