import { BadRequestException, Param, type PipeTransform, Query } from '@nestjs/common';

import { appError } from '../errors/app-error';

/** A MongoDB ObjectId in its only URL form: 24 hexadecimal characters. */
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

export interface ObjectIdPipeOptions {
  /**
   * A missing value (or an empty `?id=`) passes through as `undefined`, for
   * filters the route treats as "not given". A value that is present must
   * still be an ObjectId.
   */
  optional?: boolean;
}

/**
 * Rejects an id that is not an ObjectId with 400 INVALID_ID, before it reaches
 * a service that would turn it into `new Types.ObjectId(...)` and fail with a
 * 500 (`GET /orders/merchant-revenue-chart` did, found by the 2026-10-17 k6 run).
 *
 * Not @nestjs/mongoose's IsObjectIdPipe: that one uses `Types.ObjectId.isValid`,
 * which accepts any 12-character string, and answers in English with the raw
 * input echoed back, outside the en/fr/ar error catalog.
 *
 * Returns the string unchanged, so services keep their `id: string` signatures.
 * Used as an instance (it has no dependencies), never resolved through DI.
 */
class ObjectIdPipe implements PipeTransform<unknown, string | undefined> {
  constructor(private readonly options: ObjectIdPipeOptions = {}) {}

  transform(value: unknown): string | undefined {
    if (this.options.optional === true && (value === undefined || value === '')) {
      return undefined;
    }
    if (typeof value !== 'string' || !OBJECT_ID_HEX.test(value)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }
    return value;
  }
}

const REQUIRED = new ObjectIdPipe();
const OPTIONAL = new ObjectIdPipe({ optional: true });

/**
 * `@ObjectIdParam('id') id: string` - a route parameter naming a MongoDB
 * document. The Semgrep rule `wfa-route-id-must-be-validated` fails CI for an
 * id parameter that uses plain `@Param`.
 */
export const ObjectIdParam = (name: string): ParameterDecorator => Param(name, REQUIRED);

/**
 * `@ObjectIdQuery('establishmentId') establishmentId?: string` - an id from the
 * query string. Pass `{ optional: true }` where the route treats a missing id
 * as "no filter".
 */
export const ObjectIdQuery = (
  name: string,
  options: ObjectIdPipeOptions = {},
): ParameterDecorator => Query(name, options.optional === true ? OPTIONAL : REQUIRED);
