import { CanActivate, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { assertSignupOpen } from '../../app-config/signup-policy';

/**
 * Refuses an email sign-up route while `FEATURE_NEW_SIGNUPS` is off
 * (403 `SIGNUPS_PAUSED`). A guard runs before interceptors, so a refused
 * multipart sign-up never uploads its profile image.
 */
@Injectable()
export class SignupOpenGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(): boolean {
    assertSignupOpen(this.configService, 'email');
    return true;
  }
}
