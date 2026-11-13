'use client';

import { useLocale, useTranslations } from 'next-intl';

import type { MerchantWins } from '@/services/dashboard.service';

type Fund = MerchantWins['fund'];
type Category = NonNullable<Fund['season']>['activeCategory'];

/**
 * What the community fund bought this season with every shop's sales, the
 * shop counted among them, then the shop's own part. "Funded", never
 * "donated" (the money is the platform's) and never "delivered": no
 * delivery is recorded yet (`.claude/work/merchant-wins-page.md`).
 */
export function WinsCommunity({ fund }: { fund: Fund }) {
  const t = useTranslations('dashboard.merchantWins');
  const locale = useLocale();
  const list = (items: ReadonlyArray<{ category: Category; count: number }>) =>
    new Intl.ListFormat(locale, { type: 'conjunction' }).format(
      items.map(item => t(`items.${item.category}`, { count: item.count })),
    );

  return (
    <section
      className='rounded-2xl bg-primary-500 p-lg text-white shadow-soft'
      aria-labelledby='wins-community-title'
    >
      <h2 id='wins-community-title' className='font-heading text-lg text-white'>
        {t('community.title')}
      </h2>

      {fund.season ? (
        <>
          {fund.season.items.length > 0 ? (
            <p data-testid='wins-season' className='mt-sm text-md text-white'>
              {t('community.season')}{' '}
              <span className='font-bold text-secondary'>{list(fund.season.items)}</span>.
            </p>
          ) : (
            <p className='mt-sm text-md text-white'>{t('community.seasonEmpty')}</p>
          )}
          {/* "One of N" only for a shop whose sales are among them. */}
          {fund.season.businesses > 0 && (
            <p data-testid='wins-businesses' className='mt-xs text-sm text-primary-100'>
              {t(fund.mine?.contributed ? 'community.businesses' : 'community.businessesOthers', {
                count: fund.season.businesses,
              })}
            </p>
          )}
        </>
      ) : (
        <p data-testid='wins-season-unavailable' className='mt-sm text-sm text-primary-100'>
          {t('community.unavailable')}
        </p>
      )}
      <p className='mt-sm text-sm text-primary-100'>{t('community.order')}</p>

      {fund.mine && (
        <div className='mt-md border-t border-white/15 pt-md'>
          <p className='text-sm font-semibold text-primary-100'>{t('community.mine')}</p>
          <p data-testid='wins-mine' className='mt-xs text-md text-white'>
            {fund.mine.items.length > 0 ? (
              <span className='font-bold text-secondary'>{list(fund.mine.items)}</span>
            ) : (
              t('community.mineNone')
            )}
          </p>
          {fund.season && fund.mine.nextItemProgress > 0 && (
            <div className='mt-sm'>
              <p className='text-sm text-primary-100'>
                {t('community.next', {
                  item: t(`itemOne.${fund.season.activeCategory}`),
                  percent: fund.mine.nextItemProgress,
                })}
              </p>
              <div
                role='progressbar'
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={fund.mine.nextItemProgress}
                aria-label={t('community.mine')}
                className='mt-xs h-2 w-full overflow-hidden rounded-full bg-primary-700'
              >
                <div
                  className='h-full rounded-full bg-secondary'
                  style={{ width: `${fund.mine.nextItemProgress}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
