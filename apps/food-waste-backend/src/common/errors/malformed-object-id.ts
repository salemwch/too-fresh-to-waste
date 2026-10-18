import { BadRequestException } from '@nestjs/common';
import mongoose from 'mongoose';

import { appError } from './app-error';

/**
 * Whether `error` is MongoDB refusing a malformed ObjectId: Mongoose casting a
 * query value (`CastError`, kind ObjectId), or the driver building one
 * (`new Types.ObjectId('x')` throws a BSONError).
 *
 * Only that exact BSON failure counts. Other BSON errors (a document too large,
 * a bad type) are server faults and must stay 500.
 */
function isMalformedObjectIdError(error: unknown): boolean {
  if (error instanceof mongoose.Error.CastError) {
    return error.kind === 'ObjectId';
  }
  return (
    mongoose.mongo.BSON.BSONError.isBSONError(error) &&
    error.message.startsWith('input must be a 24 character hex string')
  );
}

/**
 * The global filter's safety net: a malformed id that reached the database
 * layer is the caller's mistake, so it answers 400 INVALID_ID, not 500.
 * Route parameters are checked earlier by `@ObjectIdParam`; this covers every
 * other way a bad id can arrive (a body field, a query string, an old route).
 */
export function asMalformedObjectIdException(error: unknown): BadRequestException | null {
  return isMalformedObjectIdError(error) ? new BadRequestException(appError('INVALID_ID')) : null;
}
