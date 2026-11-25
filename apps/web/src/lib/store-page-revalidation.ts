/**
 * What `/api/revalidate/store` checks and drops. Kept out of the route file:
 * a route module may export only its handlers and segment options.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

import { STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH } from '@foodwaste/shared';
import { revalidatePath, revalidateTag } from 'next/cache';

import { locales } from '@/i18n/config';

import { PUBLIC_STORE_LIST_TAG, publicStoreTag } from './public-api';

/** The website's copy of the secret the API sends, or null when none usable is set. */
export function configuredRevalidateSecret(): string | null {
  const secret = process.env['STORE_PAGE_REVALIDATE_SECRET']?.trim() ?? '';
  return secret.length >= STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH ? secret : null;
}

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/**
 * Whether an `Authorization` header carries exactly `expected` as a bearer
 * token. Compared in constant time over SHA-256 digests, so neither the
 * secret's characters nor its length leak through timing.
 */
export function bearerMatches(header: string | null, expected: string): boolean {
  // No token reads as '', which never matches: `expected` is never empty. Always
  // compared, even then, so a refusal costs the same.
  const given = /^bearer (.+)$/i.exec(header?.trim() ?? '')?.[1] ?? '';
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Drops a store's public page at once: its data (expired, not
 * stale-while-revalidate, so the next visitor never gets the old page), the
 * page in every locale, and the store list with the sitemap that reads it.
 * Each is rebuilt on its next visit.
 */
export function revalidateStorePages(slug: string): void {
  revalidateTag(publicStoreTag(slug), { expire: 0 });
  for (const locale of locales) {
    revalidatePath(`/${locale}/m/${slug}`);
  }
  revalidateTag(PUBLIC_STORE_LIST_TAG, { expire: 0 });
  revalidatePath('/sitemap.xml');
}
