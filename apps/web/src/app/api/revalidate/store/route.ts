import { isPublicSlug } from '@foodwaste/shared';
import { type NextRequest, NextResponse } from 'next/server';

import {
  bearerMatches,
  configuredRevalidateSecret,
  revalidateStorePages,
} from '@/lib/store-page-revalidation';

const NO_STORE = { 'Cache-Control': 'no-store' };

const reply = (body: Record<string, unknown>, status: number) =>
  NextResponse.json(body, { status, headers: NO_STORE });

/**
 * POST /api/revalidate/store `{ slug }` (`STORE_PAGE_REVALIDATE_PATH`)
 *
 * Called by the API after a write that changes what a store's public page
 * shows (hidden, suspended, rejected, closed, reactivated): the page leaves
 * the site at once instead of after its five-minute expiry, which stays the
 * fallback when this call fails.
 *
 * Only the API may call it: `Authorization: Bearer <STORE_PAGE_REVALIDATE_SECRET>`,
 * compared in constant time. With no usable secret configured here, every
 * call is refused (503), so a forgotten setting can never leave it open.
 */
export async function POST(request: NextRequest) {
  const secret = configuredRevalidateSecret();
  if (secret === null) {
    return reply({ error: 'not_configured' }, 503);
  }
  if (!bearerMatches(request.headers.get('authorization'), secret)) {
    return reply({ error: 'unauthorized' }, 401);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return reply({ error: 'invalid_body' }, 400);
  }
  const slug = (body as { slug?: unknown } | null)?.slug;
  if (typeof slug !== 'string' || !isPublicSlug(slug)) {
    return reply({ error: 'invalid_slug' }, 400);
  }

  revalidateStorePages(slug);
  return reply({ revalidated: true }, 200);
}
