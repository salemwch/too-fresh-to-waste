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

/** Multer for the prize route: one `image` part, cut past the cap. */
const PrizeImageMulterInterceptor = FileInterceptor('image', {
  limits: { fileSize: PRIZE_IMAGE_MAX_UPLOAD_MB * 1024 * 1024 },
});

/**
 * Nest's FileInterceptor for the `image` part, with its size refusal answered
 * as the storage service answers one: 400 `FILE_TOO_LARGE` in the caller's
 * language, naming the limit that applies (the smaller of the route's cap and
 * the service's). Multer's own answer is a 413 with English developer text
 * ("File too large"). Mapped by status, not by multer's message, which changes
 * between releases. Any other multer refusal passes through unchanged, and so
 * do the handler's own errors (they travel in the returned Observable).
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
        const maxMb = Math.min(PRIZE_IMAGE_MAX_UPLOAD_MB, this.storage.maxFileSizeMb());
        throw new BadRequestException(appError('FILE_TOO_LARGE', { maxMb }));
      }
      throw error;
    }
  }
}
