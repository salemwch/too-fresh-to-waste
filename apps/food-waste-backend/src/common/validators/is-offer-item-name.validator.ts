import { OfferItemSchema } from '@foodwaste/shared';
import { ValidateBy, type ValidationArguments, type ValidationOptions } from 'class-validator';

/**
 * An offer item's `name`: required on an `other` item (the shop's own name
 * for what it holds) and refused on a category item, whose label is
 * translated where it is shown. The rule is `OfferItemSchema` in
 * @foodwaste/shared, the one the forms apply before sending.
 *
 * Refused with the catalogue's VALIDATION_FORMAT, so the client shows it in
 * the caller's language (`common/errors/validation-errors.ts`).
 */
export function IsOfferItemName(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isOfferItemName',
      validator: {
        validate: (value: unknown, args?: ValidationArguments): boolean => {
          // The whole item, so the schema's one rule decides both ways: a name
          // on `other` only, and always on it. An unknown id fails here too;
          // `IsIn` on `id` names that field.
          const id = (args?.object as { id?: unknown } | undefined)?.id;
          return OfferItemSchema.safeParse({ id, name: value }).success;
        },
      },
    },
    { message: 'VALIDATION_FORMAT', ...options },
  );
}
