import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { cache } from 'react';

import { Header } from '@/components/layout';
import { fetchPublicMerchant } from '@/lib/public-api';
import { buildPageMetadata } from '@/lib/seo-metadata';

import { StorePage } from './_components/StorePage';

import type { Locale } from '@/i18n/config';
import type { Metadata } from 'next';

interface StorePageProps {
  params: Promise<{ locale: string; slug: string }>;
}

/**
 * A cached page (ISR), refreshed in the background at most every five minutes,
 * the same as the API's own cache (`PUBLIC_STORE_CACHE_SECONDS`; Next only
 * accepts a literal here, so the route test holds the two together).
 * Each store is rendered on its first visit after a deploy and served from the
 * cache after that, so no visitor waits on the API again; nothing is rendered
 * at build, so a slow or failing API can never fail a deploy. A hidden store's
 * 404 is cached the same five minutes.
 *
 * It answered 500 in production on 2026-11-23 while the root `not-found.tsx`
 * read the locale cookie (no page could be cached then); that is fixed at the
 * source. The build renders no store, so only tests/visual/store-page.spec.ts
 * (a real store on the production build) would see anything in this tree that
 * reads the request: it turns every store into a 500 at runtime.
 * Not `dynamic = 'force-static'`: it empties the request, and the French and
 * Arabic 404 came out in English.
 */
export const revalidate = 300;

export function generateStaticParams(): { slug: string }[] {
  return [];
}

/** One request per render: metadata and page share it. */
const loadStore = cache(fetchPublicMerchant);

export async function generateMetadata({ params }: StorePageProps): Promise<Metadata> {
  const { locale, slug } = await params;
  const store = await loadStore(slug);
  if (!store) notFound();

  const t = await getTranslations({ locale, namespace: 'storePage.meta' });
  return buildPageMetadata({
    path: `/m/${store.slug}`,
    locale: locale as Locale,
    title: t('title', { name: store.name }),
    description:
      store.impact.mealsRecovered > 0
        ? t('description', { name: store.name, count: store.impact.mealsRecovered })
        : t('descriptionNew', { name: store.name }),
  });
}

/**
 * A store's public page (`.claude/work/merchant-impact-social-proof.md` PR B).
 * A hidden or unknown store is a real 404 before anything streams, which is
 * why this route has no `loading.tsx` (DESIGN.md §19-E56).
 */
export default async function StoreRoute({ params }: StorePageProps) {
  const { locale, slug } = await params;
  setRequestLocale(locale);

  const store = await loadStore(slug);
  if (!store) notFound();

  return (
    <>
      <Header />
      {await StorePage({ store, locale })}
    </>
  );
}
