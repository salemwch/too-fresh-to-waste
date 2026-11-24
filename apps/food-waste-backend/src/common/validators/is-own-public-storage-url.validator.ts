import { ValidateBy, type ValidationOptions } from 'class-validator';

import { isOwnPublicStorageUrl } from '../utils/own-public-storage-url';

/**
 * A link to a public object of our own Supabase storage (exact project host
 * and bucket), the only place an uploaded image the apps load may live. The
 * rule is `isOwnPublicStorageUrl`; the environment is read per validation.
 *
 * Refused with the catalogue's VALIDATION_FORMAT, so the client shows it in
 * the caller's language (`common/errors/validation-errors.ts`).
 */
export function IsOwnPublicStorageUrl(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isOwnPublicStorageUrl',
      validator: {
        validate: (value: unknown): boolean => isOwnPublicStorageUrl(value),
      },
    },
    { message: 'VALIDATION_FORMAT', ...options },
  );
}
