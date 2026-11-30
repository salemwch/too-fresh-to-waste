import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Observable } from 'rxjs';

import { appError } from '../common/errors';
import { SupabaseStorageService } from '../common/services/supabase-storage.service';

/**
 * The most a prize picture's body may carry, in MB. Multer stops reading past
 * it, so an oversized upload is never held whole in memory (same cap as the
 * offer images, `offers.module.ts`). The storage service still checks its own
 * `SUPABASE_MAX_FILE_SIZE_MB` on what gets through.
 */
export const PRIZE_IMAGE_MAX_UPLOAD_MB = 10;

/**
 * The largest prize picture accepted, in MB: the route's cap or the storage
 * service's limit, whichever is lower. The refusal names it and the admin
 * form reads it (`GET /voting/admin/prize-images/settings`).
 */
export function prizeImageMaxUploadMb(
  storage: Pick<SupabaseStorageService, 'maxFileSizeMb'>,
): number {
  return Math.min(PRIZE_IMAGE_MAX_UPLOAD_MB, storage.maxFileSizeMb());
}

/** Multer for the prize route: one `image` part, cut past the cap. */
const PrizeImageMulterInterceptor = FileInterceptor('image', {
  limits: { fileSize: PRIZE_IMAGE_MAX_UPLOAD_MB * 1024 * 1024 },
});

/**
 * Nest's FileInterceptor for the `image` part, with every multer refusal
 * answered as a catalogued 400 in the caller's language. A body over the cap
 * is `FILE_TOO_LARGE`, naming the limit that applies
 * (`prizeImageMaxUploadMb`), as the storage service answers one; multer's own
 * answer is a 413 with English developer text ("File too large"). Any other
 * refusal (a file in another field, a second file, too many parts, a
 * malformed or cut-off multipart body) is `FILE_UPLOAD_UNREADABLE` instead of
 * Nest's English 400, or a 500 for a busboy error Nest does not map. Mapped
 * by status, not by multer's message, which changes between releases. The
 * handler's own errors travel in the returned Observable and pass unchanged.
 */
@Injectable()
export class PrizeImageUploadInterceptor implements NestInterceptor {
  private readonly multer: NestInterceptor = new PrizeImageMulterInterceptor();

  constructor(private readonly storage: SupabaseStorageService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    try {
      const handled = await this.multer.intercept(context, next);
      return handled as Observable<unknown>;
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === HttpStatus.PAYLOAD_TOO_LARGE) {
        const maxMb = prizeImageMaxUploadMb(this.storage);
        throw new BadRequestException(appError('FILE_TOO_LARGE', { maxMb }));
      }
      throw new BadRequestException(appError('FILE_UPLOAD_UNREADABLE'));
    }
  }
}
