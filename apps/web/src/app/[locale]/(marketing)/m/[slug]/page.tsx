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
 * Store pages are built on first visit, not at build time: the list changes
 * with every approval, and a build must not depend on the API.
 */
export function generateStaticParams(): Array<{ slug: string }> {
  return [];
}

/**
 * The same five minutes as the API's own cache of this page
 * (`PUBLIC_STORE_CACHE_SECONDS`; a segment option must be a literal, so
 * route.test.tsx holds the two equal), so a store hidden for cause leaves
 * the web soon after it is hidden: stale-while-revalidate, so the first visit
 * after five minutes still gets the cached page and starts the rebuild, and
 * the visits after it get the 404. The spec's hour was before that cache.
 */
export const revalidate = 300;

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
