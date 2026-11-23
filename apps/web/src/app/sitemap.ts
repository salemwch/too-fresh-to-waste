import * as Sentry from '@sentry/nextjs';

import { fetchPublicMerchantSlugs } from '@/lib/public-api';
import { staticSitemapEntries, storeSitemapEntries } from '@/lib/sitemap-entries';

import type { MetadataRoute } from 'next';

/**
 * Hourly, as often as the web reads the store list (`PUBLIC_STORE_LIST_REVALIDATE_SECONDS`;
 * a segment option must be a literal, so `sitemap-routes.test.ts` holds the two
 * equal). A store approved now shows in the sitemap an hour or so later
 * (stale-while-revalidate: the first request after the hour starts the rebuild).
 */
export const revalidate = 3600;

/**
 * Every page in the repo, then the store pages. When the store list cannot be
 * read, the rest of the sitemap still ships and the store segment is left out
 * until the next refresh: a build or a sitemap must not fail with the API.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries = staticSitemapEntries();
  let slugs: string[] = [];
  try {
    slugs = await fetchPublicMerchantSlugs();
  } catch (error) {
    Sentry.captureException(error);
  }
  return [...entries, ...storeSitemapEntries(slugs)];
}
