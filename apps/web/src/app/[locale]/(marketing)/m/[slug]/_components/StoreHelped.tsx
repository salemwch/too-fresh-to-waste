import { getTranslations } from 'next-intl/server';

import { IMPACT_METHODOLOGY, IMPACT_METHODOLOGY_SOURCES } from '@foodwaste/shared';

import { formatDecimal, formatImpact } from '@/lib/format';

import { Estimate } from './StoreHero';
import { FUND_ITEM_KEYS, hasSales, isKnownFundItem, type FundItem } from './store-page-model';

import type { PublicMerchantProfile } from '@/lib/public-api';

const CARD = 'rounded-md border border-brand-deep/10 bg-white p-lg shadow-sm';
const LINK =
  'font-medium text-brand-green underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2';

interface StoreHeldProps {
  store: PublicMerchantProfile;
  locale: string;
}

/**
 * Who the store's sales helped, on cream: children, the elderly (the fund's
 * own words and order, owner 2026-11-23), then the planet, never the hero.
 * The fund is items, never money; the copy says the money is our share of the
 * sale, so no reader takes it for the shop's donation.
 */
export async function StoreHelped({ store, locale }: StoreHeldProps) {
  const t = await getTranslations({ locale, namespace: 'storePage' });
  const tItems = await getTranslations({ locale, namespace: 'dashboard.merchantWins' });
  // Nothing sold yet: "nothing yet" rather than a card of zeros labelled an estimate.
  const sold = hasSales(store);

  const items = (all: readonly FundItem[]) => {
    // A category this build has no words for (the API deployed first) is left out, never shown raw.
    const list = all.filter(item => isKnownFundItem(item.category));
    return list.length > 0 ? (
      <ul className='space-y-xs'>
        {list.map(item => (
          <li key={item.category} className='text-md font-semibold tabular-nums'>
            {tItems(FUND_ITEM_KEYS[item.category], { count: item.count })}
          </li>
        ))}
      </ul>
    ) : (
      <p className='text-md text-brand-deep/75'>{t('helped.nothingYet')}</p>
    );
  };

  const planet = [
    [
      t('planet.food'),
      t('planet.kg', { value: formatImpact(locale, 'foodKg', store.impact.foodKg) }),
    ],
    [t('planet.co2'), t('planet.kg', { value: formatImpact(locale, 'co2Kg', store.impact.co2Kg) })],
    [
      t('planet.water'),
      t('planet.litres', {
        value: formatImpact(locale, 'waterLitres', store.impact.waterLitres),
        count: store.impact.waterLitres,
      }),
    ],
    [
      t('planet.trees'),
      t('planet.years', {
        value: formatImpact(locale, 'treeYears', store.impact.treeYears),
        count: store.impact.treeYears,
      }),
    ],
  ] as const;

  const figure = (value: number) => formatDecimal(locale, value, 1);
  const sources = [
    [
      t('planet.co2Source', { co2: figure(IMPACT_METHODOLOGY.co2KgPerKg) }),
      t('planet.fao'),
      IMPACT_METHODOLOGY_SOURCES.fao2013,
    ],
    [
      t('planet.waterSource', { water: figure(IMPACT_METHODOLOGY.waterLitresPerKg) }),
      t('planet.fao'),
      IMPACT_METHODOLOGY_SOURCES.fao2013,
    ],
    [
      t('planet.mealSource', { grams: figure(IMPACT_METHODOLOGY.gramsPerMeal) }),
      t('planet.wrap'),
      IMPACT_METHODOLOGY_SOURCES.wrapMeals,
    ],
    [
      t('planet.treeSource', { kg: figure(IMPACT_METHODOLOGY.co2KgPerTreeYear) }),
      t('planet.europeanCommission'),
      IMPACT_METHODOLOGY_SOURCES.europeanCommissionTrees,
    ],
  ] as const;

  return (
    <section
      aria-labelledby='store-helped'
      className='bg-brand-cream px-md py-3xl text-brand-deep md:px-lg md:py-4xl lg:px-xl lg:py-5xl'
    >
      <div className='mx-auto max-w-7xl'>
        <h2
          id='store-helped'
          className='font-heading text-3xl font-semibold tracking-tight md:text-4xl'
        >
          {t('helped.title')}
        </h2>
        <p className='mt-sm max-w-2xl text-md leading-relaxed text-brand-deep/75'>
          {t('helped.lead')}
        </p>
        {store.fund.totalItems === 0 && (
          <p className='mt-sm max-w-2xl text-md font-medium'>{t('helped.fundEmpty')}</p>
        )}

        <div className='mt-xl grid gap-md md:grid-cols-3'>
          <section aria-labelledby='helped-children' className={CARD}>
            <h3 id='helped-children' className='font-heading text-2xl font-semibold'>
              {t('helped.children')}
            </h3>
            <p className='mt-xs mb-md text-sm text-brand-deep/75'>{t('helped.childrenBody')}</p>
            {items(store.fund.children)}
          </section>

          <section aria-labelledby='helped-elderly' className={CARD}>
            <h3 id='helped-elderly' className='font-heading text-2xl font-semibold'>
              {t('helped.elderly')}
            </h3>
            <p className='mt-xs mb-md text-sm text-brand-deep/75'>{t('helped.elderlyBody')}</p>
            {items(store.fund.elderly)}
          </section>

          <section aria-labelledby='helped-planet' className={CARD}>
            <h3 id='helped-planet' className='font-heading text-2xl font-semibold'>
              {t('planet.title')}
              {sold && <Estimate label={t('estimate')} />}
            </h3>
            {sold ? (
              <dl className='mt-md grid grid-cols-[1fr_auto] gap-x-md gap-y-sm text-md'>
                {planet.map(([label, value]) => (
                  <div key={label} className='contents'>
                    <dt>{label}</dt>
                    <dd className='text-end font-semibold tabular-nums'>{value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className='mt-md text-md text-brand-deep/75'>{t('helped.nothingYet')}</p>
            )}
          </section>
        </div>

        <div className='mt-lg max-w-3xl space-y-xs text-sm text-brand-deep/75'>
          <p>{t('planet.method')}</p>
          <ul className='space-y-xs'>
            {sources.map(([sentence, source, href]) => (
              <li key={sentence}>
                {sentence}{' '}
                <a href={href} target='_blank' rel='noopener noreferrer' className={LINK}>
                  {source}
                </a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
