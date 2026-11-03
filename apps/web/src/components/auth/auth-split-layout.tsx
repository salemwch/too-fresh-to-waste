'use client';

import type { ReactNode } from 'react';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { ChevronLeft } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import '../../app/[locale]/(merchant-onboarding)/merchant-signup/merchant-signup.css';

/**
 * The full-screen split layout of login, forgot-password, reset-password and
 * verify-email: the brand hero on one side, the page's own content on the
 * other. It was four hand-copied 50-line blocks.
 *
 * It owns the page chrome too. These pages used to be a `fixed inset-0 z-50`
 * overlay drawn over the (auth) layout's logo and language switcher, which
 * stayed in the Tab order underneath, invisible, while the visible page had
 * no way to change language. The (auth) layout no longer draws that header
 * for them, and the switcher lives here, in the top bar beside the back link.
 */
/**
 * The Suspense fallback of the split pages: the same two panels, empty, so the
 * page does not jump from a centred card to the full-screen layout when the
 * URL has been read.
 */
export function AuthSplitFallback() {
  return (
    <div className='fixed inset-0 flex flex-col overflow-hidden lg:flex-row' aria-busy='true'>
      <div className='relative flex flex-[1.1] lg:flex-1 bg-[hsl(174,72%,17%)]' />
      <div className='flex flex-1 bg-background' />
    </div>
  );
}

export function AuthSplitLayout({
  back,
  children,
}: {
  /**
   * Where the back chevron goes, and its accessible name. `onNavigate`
   * replaces the client navigation (the href stays, for a new tab): the
   * reset-password page leaves with a full-load `location.replace`.
   */
  back: { href: string; label: string; onNavigate?: () => void };
  children: ReactNode;
}) {
  const tHero = useTranslations('merchantSignup');

  return (
    <div className='merchant-signup-theme fixed inset-0 flex flex-col overflow-hidden lg:flex-row'>
      {/* bg-[hsl(174,72%,17%)] is the base colour: keeps the panel dark while
          hero-bg.jpg is loading. */}
      <div className='relative flex flex-[1.1] flex-col justify-between px-xl py-md sm:py-2xl sm:px-4xl lg:flex-1 lg:p-3xl bg-[hsl(174,72%,17%)]'>
        <Image
          src='/images/hero-bg.jpg'
          alt=''
          fill
          sizes='(max-width: 1024px) 100vw, 55vw'
          className='object-cover'
          preload
          // 85% of it is under the overlay below, so 50 is indistinguishable
          // from 85 and roughly halves the bytes of the page's LCP image.
          quality={50}
        />
        <div className='absolute inset-0 bg-[hsl(174,72%,17%)] opacity-85' />

        <div className='relative z-10 flex h-full flex-col justify-between gap-sm sm:gap-xl lg:gap-4xl'>
          <Link href='/' className='flex items-center gap-sm transition-opacity hover:opacity-80'>
            <Image
              src='/images/image.svg'
              alt=''
              width={32}
              height={32}
              className='brightness-0 invert sm:w-6'
            />
            <span className='text-sm font-semibold tracking-wide text-white sm:text-base lg:text-lg'>
              Too Fresh To Waste
            </span>
          </Link>

          <div className='flex max-w-xl flex-1 flex-col justify-center'>
            <span className='mb-xs inline-block w-fit rounded-full bg-white/15 px-md py-xs text-xs font-semibold uppercase tracking-[0.2em] text-white/80 sm:mb-lg sm:px-xl sm:py-1.5 sm:text-[10px] sm:tracking-[0.25em]'>
              {tHero('heroBadge')}
            </span>
            <h1
              className='mb-xs text-xl font-bold leading-[1.2] text-white sm:mb-sm sm:text-2xl lg:mb-md lg:text-4xl'
              style={{ fontFamily: 'var(--font-serif)' }}
            >
              {tHero('heroTitle')}
            </h1>
            <p className='mb-xs text-xs leading-snug text-white/75 sm:mb-lg sm:text-sm sm:leading-relaxed lg:mb-2xl lg:text-lg'>
              {tHero('heroTitleAccent')}
            </p>
            <p className='hidden text-white/75 sm:block sm:text-xs lg:text-base'>
              {tHero('heroDescription')}
            </p>
          </div>
        </div>
      </div>

      {/* min-h-0 + overflow-y-auto + my-auto: centred when it fits, scrollable
          (never clipped) on a short phone screen. */}
      <main className='flex min-h-0 flex-1 flex-col items-center overflow-y-auto bg-background px-xl py-2xl sm:p-4xl lg:p-4xl'>
        <div className='my-auto w-full max-w-md space-y-xl sm:space-y-2xl'>
          <div className='flex items-center justify-between gap-sm'>
            <Link
              href={back.href}
              {...(back.onNavigate
                ? {
                    onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
                      // A modified click (new tab) stays the browser's.
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      back.onNavigate?.();
                    },
                  }
                : {})}
              aria-label={back.label}
              className='-ms-2.5 inline-flex size-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring'
            >
              <ChevronLeft className='h-5 w-5 rtl:-scale-x-100' aria-hidden='true' />
            </Link>
            <LanguageSwitcher buttonClassName='flex min-h-11 items-center gap-sm rounded-md border border-input px-md text-foreground transition-colors hover:bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2' />
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
