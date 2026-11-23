import { getTranslations } from 'next-intl/server';

import { AppDownloadButton } from '@/components/sections/AppDownloadButton';

import type { PublicMerchantProfile } from '@/lib/public-api';

interface StoreOffersProps {
  store: PublicMerchantProfile;
  locale: string;
}

/**
 * What the shop has on sale now, and the app to rescue it with. Bags are
 * reserved in the app only, so the page never lists them; a shop that stopped
 * trading keeps its page and history but offers nothing (owner 2026-11-23).
 */
export async function StoreOffers({ store, locale }: StoreOffersProps) {
  const t = await getTranslations({ locale, namespace: 'storePage' });

  let status: string;
  if (!store.trading) status = t('offers.stopped');
  else if (store.liveOffers > 0) status = t('offers.live', { count: store.liveOffers });
  else status = t('offers.none');

  return (
    <section
      aria-labelledby='store-offers'
      className='bg-primary-700 px-md py-3xl text-white md:px-lg md:py-4xl lg:px-xl'
    >
      <div className='mx-auto flex max-w-7xl flex-col gap-lg md:flex-row md:items-center md:justify-between'>
        <div className='max-w-2xl'>
          <h2
            id='store-offers'
            className='font-heading text-3xl font-semibold tracking-tight md:text-4xl'
          >
            {t('offers.title')}
          </h2>
          <p className='mt-sm text-lg leading-relaxed text-white/75'>{status}</p>
        </div>
        {store.trading && (
          <AppDownloadButton className='inline-flex min-h-11 shrink-0 items-center justify-center rounded-full bg-secondary px-2xl py-md text-md font-bold text-primary-900 shadow-lg outline-none transition-colors hover:bg-secondary-light focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-primary-700'>
            {t('offers.cta')}
          </AppDownloadButton>
        )}
      </div>
    </section>
  );
}
