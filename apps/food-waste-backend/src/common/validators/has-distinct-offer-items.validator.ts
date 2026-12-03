import { duplicateOfferItem } from '@foodwaste/shared';
import { ValidateBy, type ValidationOptions } from 'class-validator';

/**
 * An offer's `items` list no item twice: each category once, and each
 * `other` item with its own name, trimmed and in any case. The rule is
 * `duplicateOfferItem` in @foodwaste/shared, the one `OfferItemsSchema`
 * (and so the forms) applies before sending.
 *
 * Refused with the catalogue's VALIDATION_FORMAT, so the client shows it in
 * the caller's language (`common/errors/validation-errors.ts`). A value that
 * is not a list of objects is left to `IsArray` and the items' own rules.
 */
export function HasDistinctOfferItems(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'hasDistinctOfferItems',
      validator: {
        validate: (value: unknown): boolean => {
          if (!Array.isArray(value) || !value.every(isItemLike)) {
            return true;
          }
          return duplicateOfferItem(value) === -1;
        },
      },
    },
    { message: 'VALIDATION_FORMAT', ...options },
  );
}

function isItemLike(value: unknown): value is { id: string; name?: string } {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { id, name } = value as { id?: unknown; name?: unknown };
  return typeof id === 'string' && (name === undefined || typeof name === 'string');
}
