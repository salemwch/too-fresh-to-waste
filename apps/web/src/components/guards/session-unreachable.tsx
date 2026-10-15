'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { WifiOff } from 'lucide-react';
import { Button } from '@foodwaste/ui';

import { useAuthStore } from '@/lib/auth';

/**
 * How long to wait before each automatic re-check: quick at first, for a
 * blip, then every 30 seconds, for an outage. Never faster: a tab left open
 * on a down backend must not hammer it.
 */
const BACKOFF_MS = [2000, 4000, 8000, 16000, 30000] as const;

/**
 * Shown by AuthGuard on a protected page whose session could not be checked
 * because the server did not answer. It neither shows the page (nothing says
 * the session is valid) nor sends anyone to sign in (nothing says it is not):
 * redirecting bounced merchants between /login and the dashboard whenever the
 * backend was down, since the edge middleware, holding a valid access cookie,
 * sent /login straight back.
 *
 * It asks AuthProvider to check again: on a backoff timer, at once when the
 * browser comes back online or the tab comes back into view, and on demand.
 */
export function SessionUnreachable() {
  const t = useTranslations('common.sessionUnreachable');
  const requestSessionCheck = useAuthStore(s => s.requestSessionCheck);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
    const timer = setTimeout(() => {
      setAttempt(n => n + 1);
      requestSessionCheck();
    }, delay);
    return () => clearTimeout(timer);
  }, [attempt, requestSessionCheck]);

  useEffect(() => {
    const now = () => requestSessionCheck();
    const whenVisible = () => {
      if (document.visibilityState === 'visible') requestSessionCheck();
    };
    window.addEventListener('online', now);
    document.addEventListener('visibilitychange', whenVisible);
    return () => {
      window.removeEventListener('online', now);
      document.removeEventListener('visibilitychange', whenVisible);
    };
  }, [requestSessionCheck]);

  return (
    <div className='flex h-screen items-center justify-center bg-background px-lg'>
      <div
        role='alert'
        className='flex max-w-sm flex-col items-center justify-center gap-md text-center'
      >
        <WifiOff className='size-12 text-muted-foreground' aria-hidden='true' />
        <h1 className='text-md font-semibold text-foreground'>{t('title')}</h1>
        <p className='text-sm text-muted-foreground'>{t('body')}</p>
        <Button onClick={requestSessionCheck}>{t('retry')}</Button>
      </div>
    </div>
  );
}
