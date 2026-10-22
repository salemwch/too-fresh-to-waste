import { ORDER_ISSUE_PHOTO_MAX_BYTES } from '@foodwaste/shared';
import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  type NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Observable } from 'rxjs';

import { appError } from '../common/errors';

/** Multer for the report route: one `photo` part, stopped past the size cap. */
const PhotoMulterInterceptor = FileInterceptor('photo', {
  limits: { files: 1, fileSize: ORDER_ISSUE_PHOTO_MAX_BYTES },
});

/**
 * What a multipart refusal answers on the report route. Multer's own messages
 * ("File too large", "Unexpected field", "Too many files") are English
 * developer text, so each is replaced by a catalogued, translated code:
 *
 * - 413 (over ORDER_ISSUE_PHOTO_MAX_BYTES): `PAYLOAD_TOO_LARGE`.
 * - 400 (a file under another field name, a second file, a malformed
 *   multipart body): `ORDER_ISSUE_PHOTO_INVALID`. On this route the only
 *   file the client sends is the photo, so any of these means the photo did
 *   not arrive as one readable `photo` part.
 *
 * Mapped by status, not by multer's message text, which changes between
 * releases (Nest's own `transformException` notes "Unexpected field" became
 * "Unexpected file field"). Anything that is not an HTTP error (the client
 * hung up mid-upload) passes through unchanged.
 */
export function toOrderIssueUploadError(error: unknown): unknown {
  if (!(error instanceof HttpException)) {
    return error;
  }
  if (error.getStatus() === HttpStatus.PAYLOAD_TOO_LARGE) {
    return new PayloadTooLargeException(appError('PAYLOAD_TOO_LARGE'));
  }
  if (error.getStatus() === HttpStatus.BAD_REQUEST) {
    return new BadRequestException(appError('ORDER_ISSUE_PHOTO_INVALID'));
  }
  return error;
}

/**
 * Nest's FileInterceptor for the `photo` part, with its refusals translated
 * (`toOrderIssueUploadError`). Multer runs before the handler, so its errors
 * reject `intercept` itself; the handler's own errors travel in the returned
 * Observable and are not touched here.
 */
@Injectable()
export class OrderIssueUploadInterceptor implements NestInterceptor {
  private readonly multer: NestInterceptor = new PhotoMulterInterceptor();

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    try {
      const handled = await this.multer.intercept(context, next);
      return handled as Observable<unknown>;
    } catch (error) {
      throw toOrderIssueUploadError(error);
    }
  }
}
