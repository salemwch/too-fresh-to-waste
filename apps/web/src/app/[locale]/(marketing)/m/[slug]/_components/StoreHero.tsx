import { getTranslations } from 'next-intl/server';

import { PhotoOrInitial } from '@/components/photo/PhotoOrInitial';
import { formatCount, formatDecimal, formatMonthYear } from '@/lib/format';
import { initialOf } from '@/lib/photo';

import { hasSales, partnerMonthInstant, storeTypeLabelKey } from './store-page-model';

import type { PublicMerchantProfile } from '@/lib/public-api';

const CHIP = 'inline-flex items-center rounded-full px-md py-xs text-sm font-medium';

interface StoreHeroProps {
  store: PublicMerchantProfile;
  locale: string;
}

/**
 * Who the store is and its headline figures, on the teal ground (concept A,
 * owner 2026-11-23): meals first, then customers served and people helped
 * when the store is past the 50-customer floor. Meals and people helped are
 * estimates and say so; customers served is a count.
 */
export async function StoreHero({ store, locale }: StoreHeroProps) {
  const t = await getTranslations({ locale, namespace: 'storePage' });
  const tTypes = await getTranslations({ locale, namespace: 'merchantSignup' });
  const tTiers = await getTranslations({ locale, namespace: 'dashboard.merchantWins.tiers' });

  const typeKey = storeTypeLabelKey(store.type);
  const typeLabel = typeKey && tTypes.has(typeKey) ? tTypes(typeKey) : null;
  const meta = [typeLabel, store.city].filter(Boolean).join(' · ');
  const tier = tTiers.has(store.tier) ? tTiers(store.tier) : null;
  const monthInstant = partnerMonthInstant(store.partnerSince);
  const month = monthInstant ? formatMonthYear(locale, monthInstant) : null;
  const rating = store.rating
    ? t('rating', {
        average: formatDecimal(locale, store.rating.average, 1),
        count: store.rating.count,
      })
    : t('noRating');

  return (
    <section
      aria-labelledby='store-name'
      className='bg-primary-500 px-md pb-4xl pt-28 text-white md:px-lg lg:px-xl lg:pb-5xl lg:pt-32'
    >
      <div className='mx-auto max-w-7xl'>
        <div className='flex items-center gap-md'>
          {/* The store's own photo (Supabase storage), else its initial. */}
          <PhotoOrInitial
            photoUrl={store.images[0] ?? null}
            initial={initialOf(store.name, locale)}
            sizes='64px'
            eager
            className='size-16 shrink-0 rounded-md'
            initialClassName='text-3xl'
          />
          <div className='min-w-0'>
            <h1
              id='store-name'
              className='font-heading text-4xl font-bold tracking-tight break-words md:text-5xl'
            >
              <bdi>{store.name}</bdi>
            </h1>
            {meta && <p className='mt-xs text-md text-white/75'>{meta}</p>}
          </div>
        </div>

        <ul className='mt-lg flex flex-wrap gap-sm'>
          {store.foundingPartner && (
            <li className={`${CHIP} bg-secondary font-semibold text-primary-900`}>
              {t('foundingPartner')}
            </li>
          )}
          {month && (
            <li className={`${CHIP} border border-secondary-light/60 text-secondary-light`}>
              {t('partnerSince', { month })}
            </li>
          )}
          {tier && (
            <li className={`${CHIP} border border-secondary-light/60 text-secondary-light`}>
              {t('level', { tier })}
            </li>
          )}
          <li
            className={`${CHIP} border border-secondary-light/60 text-secondary-light tabular-nums`}
          >
            {rating}
          </li>
        </ul>

        {hasSales(store) ? (
          <>
            {/* Sales under ~0.2 kg of recorded food round to 0 meals: no "0 meals" headline. */}
            {store.impact.mealsRecovered > 0 && (
              <div data-figure='meals' className='mt-2xl'>
                <p className='font-heading text-5xl font-bold tracking-tight text-secondary tabular-nums md:text-7xl'>
                  {t('meals', { count: store.impact.mealsRecovered })}
                  <Estimate label={t('estimate')} />
                </p>
                <p className='mt-sm max-w-2xl text-md leading-relaxed text-white/75'>
                  {t('mealsBody')}
                </p>
              </div>
            )}

            {store.customersServed !== null && store.peopleHelped !== null && (
              <dl className='mt-xl grid max-w-3xl gap-lg sm:grid-cols-2'>
                <div data-figure='customers' className='flex flex-col'>
                  <dt className='order-2 text-md text-white/75'>
                    {t('customersServed', { count: store.customersServed })}
                  </dt>
                  <dd className='order-1 text-3xl font-bold tabular-nums'>
                    {formatCount(locale, store.customersServed)}
                  </dd>
                </div>
                <div data-figure='people' className='flex flex-col'>
                  <dt className='order-2 text-md text-white/75'>
                    {t('peopleHelped', { count: store.peopleHelped })}
                    <Estimate label={t('estimate')} />
                  </dt>
                  <dd className='order-1 text-3xl font-bold tabular-nums'>
                    <span aria-describedby='people-formula'>
                      {formatCount(locale, store.peopleHelped)}
                    </span>
                  </dd>
                  <dd id='people-formula' className='order-3 mt-xs max-w-sm text-sm text-white/75'>
                    {t('peopleFormula')}
                  </dd>
                </div>
              </dl>
            )}
          </>
        ) : (
          <p className='mt-2xl max-w-2xl text-lg leading-relaxed text-white/90'>{t('newStore')}</p>
        )}
      </div>
    </section>
  );
}

/** The "estimate" tag beside a figure (the people-helped rule: never dropped). */
export function Estimate({ label }: { label: string }) {
  return (
    <span className='ms-sm inline-block rounded-full border border-current px-sm align-middle font-sans text-xs font-semibold uppercase tracking-wider'>
      {label}
    </span>
  );
}
