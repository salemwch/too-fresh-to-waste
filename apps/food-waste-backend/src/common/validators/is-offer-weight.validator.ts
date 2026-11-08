import { isOfferWeight } from '@foodwaste/shared';
import { ValidateBy, type ValidationOptions } from 'class-validator';

/**
 * An offer's `estimatedWeight`: "1.5 kg" inside the shared bounds, or '' to
 * clear it. The rule is `isOfferWeight` in @foodwaste/shared, the same one the
 * web forms apply before sending.
 *
 * Refused with the catalogue's VALIDATION_FORMAT, so the client shows it in
 * the caller's language (`common/errors/validation-errors.ts`).
 */
export function IsOfferWeight(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isOfferWeight',
      validator: {
        validate: (value: unknown): boolean => typeof value === 'string' && isOfferWeight(value),
      },
    },
    { message: 'VALIDATION_FORMAT', ...options },
  );
}
