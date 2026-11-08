import Image from 'next/image';
import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/routing';

/** The left-hand hero of the merchant sign-up. */
export function SignupHero() {
  const t = useTranslations('merchantSignup');
  return (
    <div className='relative flex flex-[1.1] flex-col justify-between px-xl py-md sm:py-2xl sm:px-4xl lg:flex-1 lg:p-3xl'>
      <Image
        src='/images/hero-bg.jpg'
        alt=''
        fill
        sizes='(max-width: 1024px) 100vw, 55vw'
        className='object-cover'
        priority
        // Under an 85% overlay, as on login: 50 looks the same as 85.
        quality={50}
      />
      <div className='absolute inset-0 bg-[hsl(174,72%,17%)] opacity-85' />

      <div className='relative z-10 flex h-full flex-col justify-between gap-sm sm:gap-xl lg:gap-4xl'>
        {/* Logo */}
        <Link href='/' className='flex items-center gap-sm transition-opacity hover:opacity-80'>
          <Image
            src='/images/image.svg'
            alt='Too Fresh To Waste'
            width={32}
            height={32}
            className='brightness-0 invert sm:w-6'
          />
          <span className='text-sm font-semibold tracking-wide text-white sm:text-base lg:text-lg'>
            Too Fresh To Waste
          </span>
        </Link>

        {/* Main hero content */}
        <div className='flex max-w-xl flex-1 flex-col justify-center'>
          <span className='mb-xs inline-block w-fit rounded-full bg-white/15 px-md py-xs text-xs font-semibold uppercase tracking-[0.2em] text-white/80 sm:mb-lg sm:px-xl sm:py-1.5 sm:text-[10px] sm:tracking-[0.25em]'>
            {t('heroBadge')}
          </span>
          <h1
            className='mb-xs text-xl font-bold leading-[1.2] text-white sm:mb-sm sm:text-2xl lg:mb-md lg:text-4xl'
            style={{ fontFamily: 'var(--font-serif)' }}
          >
            {t('heroTitle')}
          </h1>
          <p className='mb-xs text-xs leading-snug text-white/75 sm:mb-lg sm:text-sm sm:leading-relaxed lg:mb-2xl lg:text-lg'>
            {t('heroTitleAccent')}
          </p>
          <p className='hidden text-white/75 sm:block sm:text-xs lg:text-base'>
            {t('heroDescription')}
          </p>
        </div>
      </div>
    </div>
  );
}
