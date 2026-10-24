import { Logger, type PipeTransform } from '@nestjs/common';

import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AddFavoriteDto, BulkAddFavoritesDto } from '../dto/favorite.dto';

const logger = new Logger('BulkAddFavoritesPipe');

/**
 * Validates the body of `POST /favorites/bulk/add`, a JSON array of
 * AddFavoriteDto. The global ValidationPipe skips a parameter typed as an
 * array, so the items reached the service unchecked.
 *
 * The array is validated as `BulkAddFavoritesDto.items` by the application's
 * own ValidationPipe: every item as `POST /favorites` checks it, unknown
 * fields refused, at most BULK_ADD_FAVORITES_MAX, and the same coded,
 * translated 400 as any other body (a field error reads `items.1.type`). The
 * body stays the array clients were told to send.
 *
 * Used as an instance (it has no dependencies), never resolved through DI.
 */
export class BulkAddFavoritesPipe implements PipeTransform<unknown, Promise<AddFavoriteDto[]>> {
  private readonly validation = createAppValidationPipe(detail => logger.warn(detail));

  async transform(value: unknown): Promise<AddFavoriteDto[]> {
    // With `transform: true` the pipe returns a BulkAddFavoritesDto instance
    // or throws; it is typed `any` only because ValidationPipe is generic.
    const body = (await this.validation.transform(
      { items: value },
      { type: 'body', metatype: BulkAddFavoritesDto },
    )) as BulkAddFavoritesDto;
    return body.items;
  }
}
