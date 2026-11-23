'use client';

import * as Sentry from '@sentry/nextjs';
import { CircleAlert, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect } from 'react';

import { Header } from '@/components/layout';
import { Link } from '@/i18n/routing';

/**
 * The store page could not load (the API failed or timed out; a missing store
 * is a 404, not this). A page error offers a retry and a way out (DESIGN.md
 * §15.4). `retry` fetches the page again, which is what a failed request
 * needs; `reset` would only re-render what already failed.
 */
export default function StorePageError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const t = useTranslations('storePageError');

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <>
      <Header />
      <main className='flex min-h-screen flex-col items-center justify-center gap-lg bg-background px-md pb-4xl pt-28 text-center lg:pt-32'>
        <div className='flex size-14 items-center justify-center rounded-full bg-destructive/10'>
          <CircleAlert className='size-7 text-destructive' aria-hidden='true' />
        </div>
        <div className='space-y-xs'>
          <h1 className='text-lg font-semibold text-foreground'>{t('title')}</h1>
          <p className='max-w-sm text-sm text-muted-foreground'>{t('body')}</p>
        </div>
        <div className='flex flex-col items-center gap-sm sm:flex-row'>
          <button
            type='button'
            onClick={() => retry()}
            className='inline-flex min-h-11 items-center gap-sm rounded-lg bg-primary px-lg text-sm font-medium text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
          >
            <RotateCcw className='size-4' aria-hidden='true' />
            {t('retry')}
          </button>
          <Link
            href='/'
            className='inline-flex min-h-11 items-center px-lg text-sm font-medium text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
          >
            {t('home')}
          </Link>
        </div>
      </main>
    </>
  );
}
