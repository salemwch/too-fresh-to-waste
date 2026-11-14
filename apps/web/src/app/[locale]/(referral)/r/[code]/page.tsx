import Image from 'next/image';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import { getPrimaryStoreUrl, getStoreUrl } from '@/lib/app-store-links';
import { mobileAppLink } from '@/lib/mobile-app-link';

interface ReferralPageProps {
  params: Promise<{ code: string; locale: string }>;
}

export async function generateMetadata({ params }: ReferralPageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'referral' });
  return {
    title: t('metaTitle'),
    description: t('metaDescription'),
    robots: { index: false, follow: false },
  };
}

export default async function ReferralPage({ params }: ReferralPageProps) {
  const { code, locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'referral' });

  const consumerAppLink = mobileAppLink(`register?referralCode=${encodeURIComponent(code)}`);
  const businessSignupLink = `/${locale}/merchant-signup?ref=${encodeURIComponent(code)}`;
  /*
   * The app link is a custom scheme: it opens the app when it is installed and
   * does nothing at all on a computer or on a phone without it. So the store
   * links sit right under it - the referral code is on the page to type in
   * after installing.
   */
  const playStoreUrl = getPrimaryStoreUrl();
  const appStoreUrl = getStoreUrl('ios');

  return (
    <main className='flex min-h-screen flex-col items-center justify-center px-lg py-3xl'>
      <div className='w-full max-w-md space-y-4xl text-center'>
        {/* Logo / Brand */}
        <div className='space-y-sm'>
          <div className='flex justify-center'>
            <Image
              src='/images/green-header-center.png'
              alt='Too Fresh To Waste'
              width={180}
              height={45}
              loading='eager'
            />
          </div>
          <h1 className='text-base text-muted-foreground'>{t('invited')}</h1>
        </div>

        {/* Referral code badge */}
        <div className='rounded-xl border border-primary/20 bg-primary/5 px-lg py-md'>
          <p className='text-sm font-medium text-muted-foreground'>{t('codeLabel')}</p>
          {/* A long code breaks anywhere rather than pushing the page sideways at 360px. */}
          <p className='font-mono text-lg font-bold text-primary [overflow-wrap:anywhere]'>
            {code}
          </p>
        </div>

        {/* Two paths */}
        <div className='space-y-lg'>
          <h2 className='text-sm font-medium text-muted-foreground'>{t('howToJoin')}</h2>

          {/* Consumer path — opens mobile app via deep link */}
          <div className='space-y-sm'>
            <a
              href={consumerAppLink}
              className='flex w-full items-center justify-center gap-md rounded-xl bg-primary px-2xl py-lg text-primary-foreground shadow-md transition-shadow hover:shadow-lg'
            >
              <svg
                xmlns='http://www.w3.org/2000/svg'
                className='h-6 w-6'
                fill='none'
                viewBox='0 0 24 24'
                stroke='currentColor'
                strokeWidth={2}
                aria-hidden='true'
              >
                <path
                  strokeLinecap='round'
                  strokeLinejoin='round'
                  d='M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z'
                />
              </svg>
              <div className='text-start'>
                <p className='font-semibold'>{t('consumerTitle')}</p>
                <p className='text-sm text-primary-foreground/80'>{t('consumerSubtitle')}</p>
              </div>
            </a>

            {/* Store fallback: where the app link goes nowhere */}
            <p className='text-sm text-muted-foreground'>{t('noApp')}</p>
            <div className='flex flex-col items-center justify-center gap-sm sm:flex-row'>
              {playStoreUrl && (
                <a
                  href={playStoreUrl}
                  target='_blank'
                  rel='noopener noreferrer'
                  className='inline-flex min-h-11 items-center justify-center rounded-full border border-primary px-lg text-sm font-semibold text-primary transition-colors hover:bg-primary/5'
                >
                  {t('getOnGooglePlay')}
                </a>
              )}
              {appStoreUrl && (
                <a
                  href={appStoreUrl}
                  target='_blank'
                  rel='noopener noreferrer'
                  className='inline-flex min-h-11 items-center justify-center rounded-full border border-primary px-lg text-sm font-semibold text-primary transition-colors hover:bg-primary/5'
                >
                  {t('getOnAppStore')}
                </a>
              )}
            </div>
            {/*
              Android is the only app published. Without an App Store link an
              iPhone visitor would see only Google Play, so the page says so.
              Shown to everyone: the page is rendered on the server, and the
              user agent is not a reliable thing to vary it on.
            */}
            {!appStoreUrl && <p className='text-sm text-muted-foreground'>{t('iosComingSoon')}</p>}
          </div>

          {/* Business path — web signup (plain anchor; path includes dynamic query string) */}
          <a
            href={businessSignupLink}
            className='flex w-full items-center justify-center gap-md rounded-xl border-2 border-primary bg-background px-2xl py-lg text-primary shadow-sm transition-shadow hover:shadow-md'
          >
            <svg
              xmlns='http://www.w3.org/2000/svg'
              className='h-6 w-6'
              fill='none'
              viewBox='0 0 24 24'
              stroke='currentColor'
              strokeWidth={2}
              aria-hidden='true'
            >
              <path
                strokeLinecap='round'
                strokeLinejoin='round'
                d='M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4'
              />
            </svg>
            <div className='text-start'>
              <p className='font-semibold'>{t('businessTitle')}</p>
              <p className='text-sm text-primary/70'>{t('businessSubtitle')}</p>
            </div>
          </a>
        </div>

        {/* Footer info */}
        <div className='space-y-xs pt-lg text-sm text-muted-foreground'>
          <p>{t('tagline')}</p>
        </div>
      </div>
    </main>
  );
}
