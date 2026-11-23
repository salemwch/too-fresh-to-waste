import { StoreHelped } from './StoreHelped';
import { StoreHero } from './StoreHero';
import { StoreOffers } from './StoreOffers';
import { StoreReviews } from './StoreReviews';

import type { PublicMerchantProfile } from '@/lib/public-api';

interface StorePageProps {
  store: PublicMerchantProfile;
  locale: string;
}

/**
 * The public store page body (concept A, owner 2026-11-23): who the store is
 * and its figures, who its sales helped with the planet last, what customers
 * say, then what is on sale.
 */
export async function StorePage({ store, locale }: StorePageProps) {
  const [hero, helped, reviews, offers] = await Promise.all([
    StoreHero({ store, locale }),
    StoreHelped({ store, locale }),
    StoreReviews({ store, locale }),
    StoreOffers({ store, locale }),
  ]);
  return (
    <main>
      {hero}
      {helped}
      {reviews}
      {offers}
    </main>
  );
}
