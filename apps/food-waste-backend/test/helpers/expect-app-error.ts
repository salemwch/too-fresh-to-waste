/**
 * Asserts that a call was refused with an HTTP status and an `appError` code,
 * the pair a client reads. Used by the unit specs of the services that throw
 * Nest HttpExceptions carrying `appError(...)` bodies.
 */
import { HttpException } from '@nestjs/common';

import type { ErrorCode } from '../../src/common/errors';

export async function expectAppError(
  call: Promise<unknown>,
  status: number,
  code: ErrorCode,
): Promise<void> {
  const error: unknown = await call.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(HttpException);
  const http = error as HttpException;
  expect({
    status: http.getStatus(),
    code: (http.getResponse() as { code?: unknown }).code,
  }).toEqual({ status, code });
}
