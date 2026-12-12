import { getTranslations } from 'next-intl/server';

import { marks } from '@/components/handdrawn';
import { SectionWave } from '@/components/sections/SectionWave';
import { Link } from '@/i18n/routing';

/**
 * The businesses whose surplus sales make the goals possible, and what each
 * of them sees of it: the food it saved and the goals filling in its
 * dashboard, the kilos on its public page. Nothing here promises a report the
 * product does not send.
 */
export async function PartnersSection({ locale }: { locale: string }) {
  const t = await getTranslations({ locale, namespace: 'humanityMission.partner' });

  return (
    <section
      aria-labelledby='humanity-partners'
      className='relative overflow-x-clip bg-primary-500 px-lg py-5xl'
    >
      <SectionWave shape='head' fill='fill-cream' />

      <div className='sr-up relative mx-auto max-w-3xl pt-4xl text-center'>
        <p className='text-sm font-semibold uppercase tracking-wider text-white/75'>
          {t('eyebrow')}
        </p>
        <h2
          id='humanity-partners'
          className='mt-md font-heading text-3xl font-bold text-white md:text-4xl'
        >
          {t.rich('headline', { underlined: marks.underlined('gold') })}
        </h2>
        <p className='mx-auto mt-xl max-w-xl text-md leading-relaxed text-white/75'>{t('body')}</p>
        <p className='mx-auto mt-md max-w-xl text-md leading-relaxed text-white/75'>
          {t('dashboard')}
        </p>

        <Link
          href='/companies'
          className='mt-3xl inline-flex items-center gap-sm rounded-full bg-white px-2xl py-md text-base font-bold text-primary-500 shadow-md transition-colors hover:bg-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-secondary focus-visible:ring-offset-2 focus-visible:ring-offset-primary-500'
        >
          {t('cta')}
          <svg
            className='h-4 w-4 rtl:rotate-180'
            fill='none'
            stroke='currentColor'
            viewBox='0 0 24 24'
            aria-hidden='true'
          >
            <path
              strokeLinecap='round'
              strokeLinejoin='round'
              strokeWidth={2}
              d='M17 8l4 4m0 0l-4 4m4-4H3'
            />
          </svg>
        </Link>
      </div>
    </section>
  );
}
