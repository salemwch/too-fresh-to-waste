import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { appError, type ErrorCode } from '../common/errors';

import { isKillSwitchOn, KillSwitch } from './feature-flags';

/** How a public sign-up makes its account. */
export type SignupChannel = 'email' | 'google';

/**
 * Why a public sign-up is refused right now, or null when it is open.
 * `FEATURE_NEW_SIGNUPS` closes every channel; `FEATURE_GOOGLE_SIGNUP` closes
 * Google only. Admin and invitation creation never come through here.
 */
export function signupRefusal(
  config: ConfigService,
  channel: SignupChannel,
): 'SIGNUPS_PAUSED' | 'GOOGLE_SIGNUP_UNAVAILABLE' | null {
  if (!isKillSwitchOn(config, KillSwitch.NEW_SIGNUPS)) {
    return 'SIGNUPS_PAUSED';
  }
  if (channel === 'google' && !isKillSwitchOn(config, KillSwitch.GOOGLE_SIGNUP)) {
    return 'GOOGLE_SIGNUP_UNAVAILABLE';
  }
  return null;
}

/** Throws 403 with the refusal's code when public sign-up is closed. */
export function assertSignupOpen(config: ConfigService, channel: SignupChannel): void {
  const refusal: ErrorCode | null = signupRefusal(config, channel);
  if (refusal) {
    throw new ForbiddenException(appError(refusal));
  }
}
