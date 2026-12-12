import { getTranslations } from 'next-intl/server';

import { MARK_DURATION, marks } from '@/components/handdrawn';

import { brand } from './rich';

/** The letter's paragraphs before its last line, in the order he wrote them. */
const PARAGRAPHS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'] as const;

/**
 * The founder's letter, the page's opening: why part of every order is given.
 * Arabic is his original; French and English are kept close to it. The page's
 * h1 is the heading above it, the one mark drawn on load (DESIGN.md §13.14).
 */
export async function LetterSection({ locale }: { locale: string }) {
  const t = await getTranslations({ locale, namespace: 'humanityMission.letter' });

  return (
    <section aria-labelledby='humanity-letter' className='bg-cream px-lg pt-36 pb-5xl'>
      <div className='mx-auto max-w-3xl text-center'>
        <p className='text-sm font-semibold uppercase tracking-wider text-primary-500'>
          {t('eyebrow')}
        </p>
        <h1
          id='humanity-letter'
          className='mx-auto mt-md max-w-2xl font-heading text-4xl font-bold leading-tight text-primary-500 md:text-6xl'
        >
          {t.rich('title', {
            underlined: marks.underlined('sky', {
              play: 'load',
              delay: 400,
              duration: MARK_DURATION.slowest,
            }),
          })}
        </h1>
      </div>

      <article
        data-letter
        className='mx-auto mt-3xl max-w-2xl rounded-md border border-brand-deep/10 bg-white p-xl text-start text-primary-500 shadow-sm md:p-3xl'
      >
        {PARAGRAPHS.map(key => (
          <p key={key} className='mt-md text-lg leading-relaxed first:mt-0'>
            {t.rich(key, { brand })}
          </p>
        ))}
        <p className='mt-lg font-heading text-xl font-bold'>{t('last')}</p>
        <p className='mt-xl font-annotation text-xl text-brand-green sm:text-2xl md:text-3xl'>
          {t('signature')}
        </p>
        <p className='mt-xs text-sm text-primary-500/75'>{t.rich('role', { brand })}</p>
      </article>
    </section>
  );
}
