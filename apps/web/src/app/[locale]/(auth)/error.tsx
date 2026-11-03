'use client';

import * as Sentry from '@sentry/nextjs';
import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { CircleAlert, RotateCcw } from 'lucide-react';
import { Link } from '@/i18n/routing';

/**
 * Error boundary for the (auth) route group.
 * Catches runtime errors in auth pages (login, register, verify-email, etc.)
 * without tearing down the entire app.
 *
 * It renders inside the (auth) layout, so its messages are there. A page
 * error offers a retry and a way out (DESIGN.md §15.4): the sign-in page, or
 * the home page.
 */
export default function AuthError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations('auth');

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <main className='flex min-h-screen flex-col items-center justify-center gap-lg bg-background p-4xl text-center'>
      <div className='flex h-14 w-14 items-center justify-center rounded-full bg-destructive/10'>
        <CircleAlert className='h-7 w-7 text-destructive' aria-hidden='true' />
      </div>
      <div className='space-y-xs'>
        <h1 className='text-lg font-semibold text-foreground'>{t('errorPage.title')}</h1>
        <p className='text-sm text-muted-foreground max-w-sm'>{t('errorPage.body')}</p>
      </div>
      <div className='flex flex-col items-center gap-sm sm:flex-row'>
        <button
          type='button'
          onClick={() => reset()}
          className='inline-flex min-h-11 items-center gap-sm rounded-lg bg-primary px-lg text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
        >
          <RotateCcw className='h-4 w-4' aria-hidden='true' />
          {t('errorPage.retry')}
        </button>
        <Link
          href='/login'
          className='inline-flex min-h-11 items-center rounded-lg border border-input px-lg text-sm font-medium text-foreground transition-colors hover:bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
        >
          {t('errorPage.login')}
        </Link>
        <Link
          href='/'
          className='inline-flex min-h-11 items-center px-lg text-sm font-medium text-primary underline-offset-2 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
        >
          {t('errorPage.home')}
        </Link>
      </div>
    </main>
  );
}
