import { Transform, type TransformFnParams } from 'class-transformer';
import { IsBoolean } from 'class-validator';

/**
 * A boolean read from a query string: `"true"` / `"1"` and `"false"` / `"0"`
 * (and the booleans themselves) become `true` / `false`. An absent value stays
 * absent, so "not asked" never turns into a `false` filter, and anything else
 * is left as it came for `@IsBoolean()` to refuse.
 *
 * It must give the same answer on its own output. The global ValidationPipe
 * and a route's own (`strictValidation()`) both transform the same query, so a
 * transform runs twice: `value === 'true' || value === true` turned an absent
 * `featured` into `false` and hid every featured offer from the admin list,
 * and `value === 'true'` turned a real `true` into `false` on the second run.
 * `test/security/transform-idempotence.spec.ts` holds every DTO transform to this.
 */
export function parseBooleanQueryValue(value: unknown): unknown {
  if (value === 'true' || value === '1') {
    return true;
  }
  if (value === 'false' || value === '0') {
    return false;
  }
  return value;
}

/** The transform `@QueryBoolean()` registers; the spec finds every query boolean by it. */
export const queryBooleanTransform = ({ value }: TransformFnParams): unknown =>
  parseBooleanQueryValue(value);

/**
 * An optional boolean query parameter (see `parseBooleanQueryValue`), with its
 * `@IsBoolean()`: the transform leaves `?flag=maybe` as it came, and without
 * the check the string reached the service and read as true. Pair it with
 * `@IsOptional()`.
 */
export const QueryBoolean =
  (): PropertyDecorator =>
  (target: object, key: string | symbol): void => {
    Transform(queryBooleanTransform)(target, key);
    IsBoolean()(target, key);
  };
