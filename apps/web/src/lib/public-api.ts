/**
 * Reads from the API's public routes for server components and the sitemap:
 * no session, no axios interceptors, Next's fetch cache. The browser never
 * calls these; `services/public.service.ts` is the client-side counterpart.
 */
import {
  DonationGoalProgressSchema,
  PUBLIC_STORE_CACHE_SECONDS,
  isPublicSlug,
  type ApiSchemas,
  type DonationGoalProgress,
} from '@foodwaste/shared';

import { SERVER_API_BASE_URL } from './server-api-base-url';

export type PublicMerchantProfile = ApiSchemas['PublicMerchantProfileDto'];

/**
 * The store page's data is kept as long as the API caches it
 * (`PUBLIC_STORE_CACHE_SECONDS`, stale-while-revalidate). A store hidden,
 * suspended, rejected or closed leaves at once: the API calls
 * `/api/revalidate/store`, which drops its page and data; five minutes is the
 * fallback when that call fails. The page is cached for the same time
 * (`m/[slug]/page.tsx`).
 */
export const PUBLIC_STORE_REVALIDATE_SECONDS = PUBLIC_STORE_CACHE_SECONDS;

/** The sitemap's store addresses: read hourly, like the sitemap itself. */
export const PUBLIC_STORE_LIST_REVALIDATE_SECONDS = 3600;

/**
 * The cache tag of one store's data, so a takedown (`/api/revalidate/store`)
 * drops that store and no other.
 */
export function publicStoreTag(slug: string): string {
  return `public-store:${slug}`;
}

/** The cache tag of the store address list the sitemap reads. */
export const PUBLIC_STORE_LIST_TAG = 'public-store-list';

/** A slow API must not hold a render for long; the error boundary takes over. */
const REQUEST_TIMEOUT_MS = 10_000;

async function getEnvelopeData(response: Response, path: string): Promise<unknown> {
  const body = (await response.json()) as { data?: unknown } | null;
  if (body === null || typeof body !== 'object' || !('data' in body)) {
    throw new Error(`GET ${path}: no data in the response`);
  }
  return body.data;
}

function isProfile(data: unknown): data is PublicMerchantProfile {
  if (data === null || typeof data !== 'object') return false;
  const page = data as Partial<Record<keyof PublicMerchantProfile, unknown>>;
  return (
    typeof page.slug === 'string' &&
    typeof page.name === 'string' &&
    typeof page.impact === 'object' &&
    page.impact !== null &&
    typeof page.fund === 'object' &&
    page.fund !== null &&
    Array.isArray(page.testimonials)
  );
}

/**
 * A store's public page (`GET /public/merchants/:slug`), or null when there is
 * none at this address: unknown, hidden (pending, rejected, closed, deleted,
 * suspended for cause), or not an address at all (the API's own rule, checked
 * here first, so a junk URL costs no request and a "." never reaches the list
 * route). Any other failure throws, so the page shows its error state and a
 * cached copy is never replaced by a broken one.
 */
export async function fetchPublicMerchant(slug: string): Promise<PublicMerchantProfile | null> {
  if (!isPublicSlug(slug)) return null;
  const path = `/public/merchants/${slug}`;
  const response = await fetch(`${SERVER_API_BASE_URL}${path}`, {
    headers: { Accept: 'application/json' },
    next: { revalidate: PUBLIC_STORE_REVALIDATE_SECONDS, tags: [publicStoreTag(slug)] },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`GET ${path}: ${response.status}`);
  }
  const data = await getEnvelopeData(response, path);
  if (!isProfile(data)) {
    throw new Error(`GET ${path}: unexpected page shape`);
  }
  return data;
}

/**
 * The address of every store page that shows (`GET /public/merchants`).
 * Throws on any failure: the sitemap decides what to do without them.
 */
export async function fetchPublicMerchantSlugs(): Promise<string[]> {
  const path = '/public/merchants';
  const response = await fetch(`${SERVER_API_BASE_URL}${path}`, {
    headers: { Accept: 'application/json' },
    next: { revalidate: PUBLIC_STORE_LIST_REVALIDATE_SECONDS, tags: [PUBLIC_STORE_LIST_TAG] },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`GET ${path}: ${response.status}`);
  }
  const data = (await getEnvelopeData(response, path)) as { slugs?: unknown } | null;
  const slugs = data?.slugs;
  if (!Array.isArray(slugs) || !slugs.every(slug => typeof slug === 'string')) {
    throw new Error(`GET ${path}: unexpected list shape`);
  }
  return slugs;
}

/**
 * The Humanity Mission page reads the goals every five minutes: a gift moves a
 * bar, and a bar a day late would tell a giver nothing happened. The page's
 * own `revalidate` matches it (a segment option must be a literal).
 */
export const DONATION_GOALS_REVALIDATE_SECONDS = 300;

/**
 * The five donation goals, each at its current round (`GET /donations/stats`,
 * public), or an empty list while the API has no pool to show (it answers
 * `data: null` then). A goal whose shape this build does not know (a category
 * added on the API first) is left out, never shown half-read. Any other
 * failure throws, so the caller decides what an unknown amount looks like.
 */
export async function fetchDonationGoals(): Promise<DonationGoalProgress[]> {
  const path = '/donations/stats';
  const response = await fetch(`${SERVER_API_BASE_URL}${path}`, {
    headers: { Accept: 'application/json' },
    next: { revalidate: DONATION_GOALS_REVALIDATE_SECONDS },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`GET ${path}: ${response.status}`);
  }
  const data = (await getEnvelopeData(response, path)) as { goals?: unknown } | null;
  if (data === null) return [];
  if (!Array.isArray(data.goals)) {
    throw new Error(`GET ${path}: unexpected stats shape`);
  }
  return data.goals.flatMap(goal => {
    const parsed = DonationGoalProgressSchema.safeParse(goal);
    return parsed.success ? [parsed.data] : [];
  });
}
