import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { HandNote, InkBag } from '@/components/handdrawn';
import { Header } from '@/components/layout';
import { AppDownloadButton } from '@/components/sections/AppDownloadButton';
import { Link } from '@/i18n/routing';
import { ClientMessages } from '@/components/i18n/ClientMessages';
import { MARKETING_ROUTE_NAMESPACES } from '@/i18n/marketing-namespaces';
import { composePageTitle } from '@/lib/page-title';
import { NOINDEX_METADATA } from '@/lib/seo-metadata';

/**
 * The 404's own title. Next.js reads it only when the page's metadata ended in
 * `notFound()` (Next 16 `createMetadataComponents` falls back to the
 * not-found boundary's metadata then, and only then), which is why every page
 * that can 404 calls `notFound()` from `generateMetadata` as well as from the
 * page. Without it the 404 carried the homepage title. Next.js already marks
 * a 404 noindex; it is stated here too so nothing depends on the status path.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'notFoundPage.meta' });
  return {
    title: { absolute: composePageTitle(t('title')) },
    description: t('description'),
    ...NOINDEX_METADATA,
  };
}

/**
 * The 404 for every locale path: unknown URLs (through `[...rest]`) and any
 * marketing page that calls `notFound()`, such as a blog slug or a city that
 * does not exist. Next.js marks it `noindex` and answers 404 on its own.
 *
 * The page that is not there is drawn as a bag with nothing in it, and the
 * note finishes the heading's sentence by pointing at the one place that is
 * full: the app (DESIGN.md §19-E37).
 */
export default async function MarketingNotFound() {
  const t = await getTranslations('notFoundPage');

  return (
    <ClientMessages namespaces={MARKETING_ROUTE_NAMESPACES['not-found']}>
      <Header />
      <main className='bg-cream text-primary-500'>
        <section
          aria-labelledby='not-found-heading'
          className='mx-auto flex max-w-2xl flex-col items-center px-lg py-5xl text-center md:py-6xl'
        >
          <InkBag tone='green' play='load' delay={150} className='size-32 md:size-40' />

          <p className='mt-xl text-xs font-bold uppercase tracking-[0.25em] text-brand-green'>
            {t('eyebrow')}
          </p>
          <h1
            id='not-found-heading'
            className='mt-sm font-heading text-4xl font-bold leading-tight md:text-5xl'
          >
            {t('title')}
          </h1>
          <p className='mt-md max-w-md text-base leading-relaxed text-primary-500/75'>
            {t('body')}
          </p>

          <HandNote
            label={t('note')}
            tone='green'
            arrow='down'
            play='load'
            delay={900}
            className='mt-2xl'
          />

          <div className='mt-sm flex w-full flex-col items-stretch gap-md sm:w-auto sm:flex-row sm:items-center'>
            <AppDownloadButton className='rounded-full bg-primary-500 px-3xl py-3.5 text-center text-sm font-bold text-white transition-colors hover:bg-primary-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 focus-visible:ring-offset-cream'>
              {t('ctaApp')}
            </AppDownloadButton>
            <Link
              href='/'
              className='rounded-full border border-primary-500/30 px-3xl py-3.5 text-center text-sm font-bold text-primary-500 transition-colors hover:border-primary-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 focus-visible:ring-offset-cream'
            >
              {t('ctaHome')}
            </Link>
          </div>
        </section>
      </main>
    </ClientMessages>
  );
}
