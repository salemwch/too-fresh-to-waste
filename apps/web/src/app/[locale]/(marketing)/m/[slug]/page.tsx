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
 * Rendered on each request, like every page in `[locale]`, and the store's
 * data is what is cached: `fetchPublicMerchant` keeps the API's answer for the
 * same five minutes as the API's own cache (stale-while-revalidate), so the API
 * is read at most once per store per five minutes.
 *
 * Not a cached page (ISR): the root `not-found.tsx` is rendered in every
 * page's tree and reads the locale cookie, so a cached page fails at runtime
 * ("changed from static to dynamic", every store answered 500 in production
 * on 2026-11-23), and forcing it static empties the headers the 404 reads its
 * language from (the French and Arabic 404 came out in English).
 * tests/visual/store-page.spec.ts holds both.
 */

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
