import { getTranslations } from 'next-intl/server';

import { InkHeart } from '@/components/handdrawn';

import { brand } from './rich';

/**
 * The owner's thank-you to the people who order, in his hand: the annotation
 * face (Caveat, Aref Ruqaa in Arabic), signed off with the drawn heart
 * (DESIGN.md §13.14 heart, §19-E57).
 */
export async function ThanksSection({ locale }: { locale: string }) {
  const t = await getTranslations({ locale, namespace: 'humanityMission.thanks' });

  return (
    <section aria-labelledby='humanity-thanks' className='bg-cream px-lg py-5xl'>
      <h2 id='humanity-thanks' className='sr-only'>
        {t('title')}
      </h2>
      <figure className='sr-up mx-auto max-w-2xl rounded-md border border-brand-deep/10 bg-white p-xl text-primary-500 shadow-sm md:p-3xl'>
        <blockquote
          data-thanks
          className='font-annotation text-2xl leading-relaxed md:text-3xl rtl:leading-loose'
        >
          {t.rich('message', { brand })}
        </blockquote>
        <InkHeart tone='green' className='mx-auto mt-md block size-10' />
      </figure>
    </section>
  );
}
