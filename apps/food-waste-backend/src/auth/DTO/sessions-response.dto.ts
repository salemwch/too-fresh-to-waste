import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * The device a session signed in from. Every field is optional: a sign-in
 * that recorded nothing (or only "unknown") lists `{}`, and a client shows its
 * own translated label.
 */
export class SessionDeviceInfoDto {
  @ApiPropertyOptional({ type: String, example: 'Pixel 8' })
  deviceName?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Read from the recorded user agent first',
    example: 'Android',
  })
  platform?: string;

  @ApiPropertyOptional({ type: String, example: 'Chrome' })
  browser?: string;

  @ApiPropertyOptional({ type: String, example: '197.0.0.10' })
  ipAddress?: string;
}

/** One signed-in device: one live refresh-token family. */
export class ActiveSessionDto {
  @ApiProperty({
    type: String,
    description:
      'The refresh-token family (uuid v4), which access tokens carry as `sid`; the id terminate-session takes',
    example: '0b8f0a52-3c1e-4d6f-9a7b-2e4c5d6f7a8b',
  })
  sessionId!: string;

  @ApiProperty({ type: () => SessionDeviceInfoDto })
  deviceInfo!: SessionDeviceInfoDto;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the device signed in (the oldest token of the session still stored)',
  })
  createdAt!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the device last refreshed its session',
  })
  lastActivityAt!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the device is signed out unless it refreshes first',
  })
  expiresAt!: string;

  @ApiProperty({ type: Boolean, description: 'True for the session this request came from' })
  isCurrentSession!: boolean;
}

/** `GET /auth/sessions`: the `data` of the envelope. */
export class ActiveSessionsResponseDto {
  @ApiProperty({ type: Boolean, example: true })
  success!: boolean;

  @ApiProperty({ type: [ActiveSessionDto], description: 'Every live session of the account' })
  sessions!: ActiveSessionDto[];
}

/**
 * `POST /auth/terminate-session/:sessionId`: the `data` of the envelope (its
 * `message` says the session was ended). 403 SESSION_NOT_FOUND when the
 * session is not a live one of this account (already ended, unknown, or
 * another account's); 400 CURRENT_PASSWORD_INCORRECT or 403
 * RECENT_SIGN_IN_REQUIRED when re-authentication for another device fails;
 * 500 INTERNAL_ERROR when ending it failed.
 */
export class SessionTerminatedResponseDto {
  @ApiProperty({ type: Boolean, example: true })
  success!: boolean;
}

/** `POST /auth/sessions/end-others`: the `data` of the envelope. */
export class OtherSessionsEndedResponseDto {
  @ApiProperty({
    type: Number,
    example: 2,
    description: 'How many other sessions were signed out (0 when there was none); this one stays',
  })
  endedCount!: number;
}

/**
 * `POST /auth/logout-all`: the `data` of the envelope. Every session of the
 * account ended, this one too (its cookies are cleared).
 */
export class AllSessionsEndedResponseDto {
  @ApiProperty({ type: Boolean, example: true })
  success!: boolean;
}
