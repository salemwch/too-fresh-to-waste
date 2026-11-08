import { BadRequestException } from '@nestjs/common';

import { appError } from '../../common/errors';
import type { PhoneNumberService } from '../../common/services/phone-number.service';

/**
 * A phone typed at sign-up, in E.164. A national number is read as Tunisian.
 * Throws 400 `INVALID_PHONE` when it is not a valid number, before anything
 * is written. Shared by the email and the Google sign-up.
 */
export function signupPhoneE164(phoneNumberService: PhoneNumberService, raw: string): string {
  const e164 = phoneNumberService.normalizePhoneNumber(raw, 'TN');
  if (e164 === null) {
    throw new BadRequestException(appError('INVALID_PHONE'));
  }
  return e164;
}
