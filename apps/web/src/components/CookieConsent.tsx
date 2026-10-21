'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/routing';
import {
  CONSENT_OPEN_EVENT,
  readConsent,
  writeConsent,
  type ConsentChoice,
  type ConsentState,
} from '@/lib/analytics-consent';
import { cn } from '@/lib/utils';

/** A first visit sees the banner after the page has settled, not over the LCP. */
const FIRST_VISIT_DELAY_MS = 1500;
const EXIT_ANIMATION_MS = 300;

function CookieIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns='http://www.w3.org/2000/svg'
      viewBox='0 0 24 24'
      fill='none'
      className={className}
      aria-hidden='true'
    >
      <circle cx='12' cy='12' r='10' fill='hsl(var(--primary))' opacity='0.15' />
      <path
        d='M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10c0-.34-.02-.675-.055-1.006a1 1 0 0 0-1.213-.862 3 3 0 0 1-3.465-1.932 1 1 0 0 0-1.052-.612A3.5 3.5 0 0 1 13 4.5a1 1 0 0 0-.465-1.11A10.06 10.06 0 0 0 12 2Z'
        fill='hsl(var(--primary))'
        opacity='0.85'
      />
      <circle cx='7.5' cy='11' r='1.25' fill='hsl(var(--primary-foreground))' opacity='0.9' />
      <circle cx='11' cy='15' r='1' fill='hsl(var(--primary-foreground))' opacity='0.7' />
      <circle cx='15' cy='12.5' r='0.75' fill='hsl(var(--primary-foreground))' opacity='0.5' />
      <circle cx='9' cy='7.5' r='0.75' fill='hsl(var(--primary-foreground))' opacity='0.6' />
    </svg>
  );
}

/**
 * The analytics consent banner (lib/analytics-consent.ts).
 *
 * Shown to anyone with no recorded choice, and again whenever "Cookie
 * settings" asks for it, so a choice can be changed or withdrawn. Only Accept
 * turns analytics on; ignoring the banner records nothing, and the Close
 * button exists only when there is already a choice to keep.
 */
export function CookieConsent() {
  const t = useTranslations('cookieConsent');
  const [visible, setVisible] = useState(false);
  const [exiting, setExiting] = useState(false);
  /** The choice on record when the banner was opened, if any. */
  const [current, setCurrent] = useState<ConsentState>('unset');
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (readConsent() !== 'unset') return undefined;
    const timer = setTimeout(() => setVisible(true), FIRST_VISIT_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const open = () => {
      setCurrent(readConsent());
      setExiting(false);
      setVisible(true);
    };
    window.addEventListener(CONSENT_OPEN_EVENT, open);
    return () => window.removeEventListener(CONSENT_OPEN_EVENT, open);
  }, []);

  // Asked for from a "Cookie settings" control: take keyboard focus with it.
  useEffect(() => {
    if (visible && current !== 'unset') dialogRef.current?.focus();
  }, [visible, current]);

  function close() {
    setExiting(true);
    setTimeout(() => {
      setVisible(false);
      setExiting(false);
    }, EXIT_ANIMATION_MS);
  }

  function choose(choice: ConsentChoice) {
    // Recorded first: leaving the page during the exit animation keeps it.
    writeConsent(choice);
    close();
  }

  if (!visible) return null;

  return (
    <div
      ref={dialogRef}
      role='dialog'
      aria-labelledby={titleId}
      tabIndex={-1}
      className={cn(
        'fixed z-50 bottom-lg start-lg end-lg sm:end-auto sm:max-w-sm',
        'rounded-2xl border border-border/50',
        'bg-background/80 backdrop-blur-xl shadow-2xl shadow-black/10',
        'p-xl',
        'transition-all duration-500 ease-out',
        exiting
          ? 'translate-y-lg opacity-0 scale-95'
          : 'translate-y-0 opacity-100 scale-100 animate-in slide-in-from-bottom-8 fade-in duration-700',
      )}
    >
      <div className='flex items-start gap-3.5'>
        <CookieIcon className='size-10 shrink-0 mt-xxs' />
        <div className='flex-1 min-w-0'>
          <h2 id={titleId} className='sr-only'>
            {t('title')}
          </h2>
          <p className='text-sm leading-relaxed text-foreground/90'>{t('message')}</p>
          {current !== 'unset' && (
            <p className='mt-1.5 text-xs font-medium text-foreground/80' aria-live='polite'>
              {current === 'accepted' ? t('statusAccepted') : t('statusDeclined')}
            </p>
          )}

          <Link
            href='/cookie-policy'
            className='inline-block mt-1.5 text-xs text-primary hover:text-primary/80 underline underline-offset-2 transition-colors'
          >
            {t('learnMore')}
          </Link>

          <div className='flex items-center gap-2.5 mt-3.5'>
            <button
              type='button'
              onClick={() => choose('accepted')}
              className={cn(
                'flex-1 h-9 rounded-full text-sm font-medium',
                'bg-primary text-primary-foreground',
                'hover:bg-primary/90 active:scale-[0.97]',
                'transition-all duration-200',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
              )}
            >
              {t('accept')}
            </button>
            <button
              type='button'
              onClick={() => choose('declined')}
              className={cn(
                'flex-1 h-9 rounded-full text-sm font-medium',
                'border border-border text-foreground/70',
                'hover:bg-muted hover:text-foreground active:scale-[0.97]',
                'transition-all duration-200',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
              )}
            >
              {t('decline')}
            </button>
          </div>
          {current !== 'unset' && (
            <button
              type='button'
              onClick={close}
              className={cn(
                'mt-sm text-xs text-foreground/70 underline underline-offset-2',
                'hover:text-foreground transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
              )}
            >
              {t('keepChoice')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
