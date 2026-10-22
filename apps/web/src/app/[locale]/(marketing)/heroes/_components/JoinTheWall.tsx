'use client';

import { ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { HighlighterMark, InkGlobe, SparkBurst, marks } from '@/components/handdrawn';
import { AppDownloadButton } from '@/components/sections/AppDownloadButton';
import { useScrollReveal } from '@/hooks/useScrollReveal';

/** The real order of things: the switch can be on before any bag, but nobody appears until one. */
const STEPS = ['rescue', 'switchOn', 'photo'] as const;

const underlined = marks.underlined('blue', { play: 'reveal', dot: true });

interface JoinTheWallProps {
  id: string;
}

/**
 * How to get on the wall, and how to get off it. The page's one primary
 * action, the app download, lives here, with a green marker under "wall" in
 * the heading. Under the button the page signs off as the owner's mockup does:
 * a handwritten line on a slant, its last words on a gold marker stroke, three
 * quick ticks and a globe with rays (DESIGN.md §19-E36). The words are real
 * text, read in order; the drawings are decoration.
 */
export function JoinTheWall({ id }: JoinTheWallProps) {
  const t = useTranslations('heroesWall.join');
  const tBand = useTranslations('heroesWall.band');
  const headingRef = useScrollReveal<HTMLDivElement>();

  return (
    <section
      id={id}
      aria-labelledby='join-heading'
      className='scroll-mt-14 bg-background px-md py-3xl md:px-lg md:py-4xl lg:px-xl lg:py-5xl'
    >
      <div className='mx-auto grid max-w-7xl gap-2xl lg:grid-cols-12 lg:gap-xl'>
        <div ref={headingRef} className='sr-up lg:col-span-5'>
          <h2
            id='join-heading'
            className='font-heading text-3xl font-semibold tracking-tight text-primary-500 md:text-4xl'
          >
            {t.rich('title', { underlined })}
          </h2>
          <p className='mt-sm text-lg leading-relaxed text-muted-foreground'>{t('subtitle')}</p>
          <AppDownloadButton className='mt-xl inline-flex h-12 items-center rounded-full bg-primary-500 px-xl text-base font-medium tracking-wide text-white transition-colors duration-150 hover:bg-primary-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'>
            {t('cta')}
          </AppDownloadButton>

          {/* One row at every width: the globe always sits beside the ticks, never under them. */}
          <div className='mt-3xl flex items-end gap-sm sm:gap-xl'>
            <p className='-rotate-6 font-annotation text-2xl font-semibold leading-snug text-primary-500 sm:text-3xl rtl:rotate-6'>
              {tBand('line1')}
              <br />
              {tBand('line2')}
              <br />
              <span className='whitespace-nowrap'>
                <HighlighterMark tone='gold' play='reveal'>
                  {tBand('line3')}
                </HighlighterMark>
                {/*
                 * The ticks follow the last line itself, not the block, whose
                 * width comes from the longest line. Aimed away from the words,
                 * so mirrored with them in Arabic.
                 */}
                <SparkBurst
                  tone='green'
                  rays={3}
                  className='ms-xs inline-block size-9 rotate-90 align-middle sm:size-10 rtl:-rotate-90'
                />
              </span>
            </p>
            <InkGlobe className='mb-xs size-14 shrink-0 sm:size-20' />
          </div>
        </div>

        <div className='lg:col-span-6 lg:col-start-7'>
          <ol className='flex flex-col gap-lg'>
            {STEPS.map((step, i) => (
              <li key={step} className={`sr-up sr-d${i + 1} flex gap-md`}>
                <span
                  aria-hidden='true'
                  className='flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-50 font-heading text-lg font-bold text-primary-500'
                >
                  {i + 1}
                </span>
                <div>
                  <h3 className='text-lg font-medium text-primary-500'>
                    {t(`steps.${step}.title`)}
                  </h3>
                  <p className='mt-xxs text-base text-muted-foreground'>
                    {t(`steps.${step}.body`)}
                  </p>
                </div>
              </li>
            ))}
          </ol>

          <p className='mt-xl text-base text-foreground'>{t('leave')}</p>

          <div className='mt-lg flex gap-sm rounded-md bg-primary-50 p-md'>
            <ShieldCheck className='mt-xxs size-4 shrink-0 text-primary-500' aria-hidden='true' />
            <div>
              <h3 className='text-sm font-semibold text-primary-500'>{t('privacyTitle')}</h3>
              <p className='mt-xxs text-sm text-primary-500'>{t('privacy')}</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
