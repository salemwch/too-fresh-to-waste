import type { FieldError } from '../../common/errors/validation-errors';
import { fieldErrorsException } from '../../common/errors/validation-errors';
import {
  isOwnPublicStorageUrl,
  ownPublicObjectPath,
  publicStorageFromEnv,
  type PublicStorage,
} from '../../common/utils/own-public-storage-url';

/** The folder of our public bucket that holds prize pictures. */
export const PRIZE_IMAGE_FOLDER = 'prizes';

/** A prize as a season write sees it: only its picture matters here. */
interface PrizeImageHolder {
  imageUrl?: string | null | undefined;
}

/** The prize's picture link, or undefined when it has none ('' and null clear it in the form). */
function linkOf(prize: PrizeImageHolder | null | undefined): string | undefined {
  const link = prize?.imageUrl;
  return typeof link === 'string' && link !== '' ? link : undefined;
}

/** Every picture link a prize list holds, each once. */
export function prizeImageLinks(prizes: readonly PrizeImageHolder[] | null | undefined): string[] {
  const links = new Set<string>();
  for (const prize of prizes ?? []) {
    const link = linkOf(prize);
    if (link !== undefined) {
      links.add(link);
    }
  }
  return [...links];
}

/**
 * Refuses a season's prize pictures that are new to it and not a public object
 * of our storage (`isOwnPublicStorageUrl`, the one rule). A link the season
 * already holds (`stored`) is not new: resent unchanged by the edit form, it is
 * accepted even when it predates the rule (a legacy Cloudinary link), so an
 * admin can still change the season's name without re-uploading every picture.
 * Same 400 as the validation pipe's: `VALIDATION_FAILED` with
 * `prizes.<i>.imageUrl` / `VALIDATION_FORMAT` for each refused prize.
 */
export function assertPrizeImageLinks(
  prizes: readonly PrizeImageHolder[],
  stored: readonly PrizeImageHolder[] = [],
  storage: PublicStorage | null = publicStorageFromEnv(),
): void {
  const kept = new Set(prizeImageLinks(stored));
  const refused: FieldError[] = [];
  prizes.forEach((prize, i) => {
    const link = linkOf(prize);
    if (link !== undefined && !kept.has(link) && !isOwnPublicStorageUrl(link, storage)) {
      refused.push({ field: `prizes.${i}.imageUrl`, code: 'VALIDATION_FORMAT' });
    }
  });
  if (refused.length > 0) {
    throw fieldErrorsException(refused);
  }
}

/** The links `before` holds that `after` no longer does. */
export function droppedPrizeImages(
  before: readonly PrizeImageHolder[] | null | undefined,
  after: readonly PrizeImageHolder[] | null | undefined,
): string[] {
  const still = new Set(prizeImageLinks(after));
  return prizeImageLinks(before).filter(link => !still.has(link));
}

/**
 * The object path of a prize picture we stored (a public object of ours under
 * `prizes/`), or null. Only such an object is ever deleted for a prize: a
 * season may also point at another public object of ours (a store photo),
 * which is not the prize's to remove.
 */
export function prizeImageObjectPath(
  link: unknown,
  storage: PublicStorage | null = publicStorageFromEnv(),
): string | null {
  const path = ownPublicObjectPath(link, storage);
  return path?.startsWith(`${PRIZE_IMAGE_FOLDER}/`) ? path : null;
}
