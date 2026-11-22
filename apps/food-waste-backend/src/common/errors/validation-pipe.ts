import { BadRequestException, ParseArrayPipe, ValidationPipe, type Type } from '@nestjs/common';
import { ValidationError } from 'class-validator';

import { appError } from './app-error';
import { validationException } from './validation-errors';

/**
 * The application's global ValidationPipe, in one place so main.ts and the
 * HTTP-level tests run the same configuration.
 *
 * Invalid input becomes coded field errors that the exception filter
 * translates per request; the English detail stays on the exception message,
 * which `onInvalid` receives for logging.
 */
export function createAppValidationPipe(onInvalid?: (detail: string) => void): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    exceptionFactory: errors => {
      const exception = validationException(errors);
      onInvalid?.(exception.message);
      return exception;
    },
  });
}

/**
 * A body that is an array of DTOs, validated item by item with the global
 * pipe's rules (the global pipe does not look inside an array). A body that is
 * not an array answers VALIDATION_FAILED; an invalid item, its coded field
 * errors.
 */
export function createAppArrayPipe(items: Type<unknown>): ParseArrayPipe {
  return new ParseArrayPipe({
    items,
    whitelist: true,
    forbidNonWhitelisted: true,
    exceptionFactory: (errors: unknown) =>
      Array.isArray(errors) && errors.every(error => error instanceof ValidationError)
        ? validationException(errors as ValidationError[])
        : new BadRequestException(appError('VALIDATION_FAILED')),
  });
}
