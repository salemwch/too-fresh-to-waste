import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';

import { APP_LOCALES, type AppLocale } from '../../common/i18n/request-locale';

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** `GET /admin/notifications/engine/stats`: Tunis days, both included, at most 92 days (so at most 91 apart). */
export class EngineStatsQueryDto {
  @ApiProperty({ type: String, example: '2026-10-01', description: 'First Tunis day (YYYY-MM-DD)' })
  @Matches(DAY_PATTERN)
  from!: string;

  @ApiProperty({ type: String, example: '2026-10-30', description: 'Last Tunis day (YYYY-MM-DD)' })
  @Matches(DAY_PATTERN)
  to!: string;
}

const REASON_MAP = { type: 'object', additionalProperties: { type: 'number' } } as const;

export class EngineStatCountsDto {
  @ApiProperty({
    type: Number,
    description:
      'Pushes FCM accepted for at least one device: not pushes shown or received (the phone may drop or hide them, for example with a notification channel turned off). Every rate is over this',
  })
  sent!: number;
  @ApiProperty({ type: Number }) opened!: number;
  @ApiProperty({ type: Number, description: 'Orders placed within 3 h, after an open' })
  attributedAfterOpen!: number;
  @ApiProperty({ type: Number, description: 'Orders placed within 3 h, without an open' })
  attributedWithoutOpen!: number;
  @ApiProperty({ type: Number, description: 'Attributed orders completed and paid, after an open' })
  purchasedAfterOpen!: number;
  @ApiProperty({
    type: Number,
    description: 'Attributed orders completed and paid, without an open',
  })
  purchasedWithoutOpen!: number;
  @ApiProperty({ type: Number, description: 'Successful purchases refunded afterwards' })
  purchaseReversed!: number;
  @ApiProperty({ type: Number }) optOutConsentRevoked!: number;
  @ApiProperty({ type: Number }) optOutPushDisabled!: number;
  @ApiProperty({ type: Number }) osPermissionRevoked!: number;
  @ApiProperty({ type: Number, description: 'Never an opt-out' })
  favoriteRemoved!: number;
  @ApiProperty({ ...REASON_MAP, description: 'Ended skipped, by reason' })
  skipped!: Record<string, number>;
  @ApiProperty({ ...REASON_MAP, description: 'Ended failed, by reason' })
  failed!: Record<string, number>;
  @ApiProperty({ ...REASON_MAP, description: 'Ended unknown (may have shown), by reason' })
  unknown!: Record<string, number>;
}

/** Each over `sent`; 0 when nothing was sent. */
export class EngineStatRatesDto {
  @ApiProperty({ type: Number }) open!: number;
  @ApiProperty({ type: Number, description: 'Attributed orders, after an open and without one' })
  attributed!: number;
  @ApiProperty({
    type: Number,
    description: 'Successful purchases (completed and paid), net of refunds',
  })
  purchase!: number;
  @ApiProperty({ type: Number, description: 'Consent revoked and push switched off' })
  optOut!: number;
  @ApiProperty({ type: Number }) optOutConsentRevoked!: number;
  @ApiProperty({ type: Number }) optOutPushDisabled!: number;
  @ApiProperty({ type: Number }) osPermissionRevoked!: number;
  @ApiProperty({ type: Number }) favoriteRemoved!: number;
}

export class EngineStatTotalDto {
  @ApiProperty({ type: () => EngineStatCountsDto }) counts!: EngineStatCountsDto;
  @ApiProperty({ type: () => EngineStatRatesDto }) rates!: EngineStatRatesDto;
}

export class EngineStatRowDto extends EngineStatTotalDto {
  @ApiProperty({ type: String, example: '2026-10-30', description: 'The Tunis day' })
  day!: string;
  @ApiProperty({ type: String, example: 'favorite_back' }) messageType!: string;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Null for a push ended before it went',
  })
  copyVersion!: number | null;
  // OpenAPI 3.0: a nullable enum lists null among its values.
  @ApiProperty({ type: String, enum: [...APP_LOCALES, null], nullable: true })
  locale!: AppLocale | null;
}

export class EngineStatsResponseDto {
  @ApiProperty({ type: String }) from!: string;
  @ApiProperty({ type: String }) to!: string;
  @ApiProperty({ type: () => EngineStatTotalDto }) total!: EngineStatTotalDto;
  @ApiProperty({ type: () => [EngineStatRowDto] }) rows!: EngineStatRowDto[];
}
