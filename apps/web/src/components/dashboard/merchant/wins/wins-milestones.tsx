'use client';

import { useTranslations } from 'next-intl';

import type { MerchantWins } from '@/services/dashboard.service';

/** The ESG tiers as badges: reached ones filled, the next one dashed, and how far to it. */
export function WinsMilestones({ milestones }: { milestones: MerchantWins['milestones'] }) {
  const t = useTranslations('dashboard.merchantWins');
  const tier = (name: string) => t(`tiers.${name}` as 'tiers.Apprenti');

  return (
    <section className='glass rounded-2xl shadow-soft p-lg' aria-labelledby='wins-milestones-title'>
      <h2 id='wins-milestones-title' className='font-heading text-lg text-primary-500'>
        {t('milestones.title')}
      </h2>
      <ul className='mt-md flex flex-wrap gap-sm'>
        {milestones.tiers.map(item => (
          <li
            key={item.name}
            data-reached={item.reached}
            className={`flex items-center gap-sm rounded-full border px-md py-xs text-sm ${
              item.reached
                ? 'border-primary-500 bg-primary-500 text-white'
                : item.name === milestones.next
                  ? 'border-dashed border-primary-500/40 text-primary-500'
                  : 'border-border text-primary-500/50'
            }`}
          >
            <span className='font-semibold'>{tier(item.name)}</span>
            <span className='tabular-nums opacity-80'>
              {t('milestones.threshold', { count: item.threshold })}
            </span>
          </li>
        ))}
      </ul>
      {milestones.next !== null && milestones.bagsToNext !== null ? (
        <div className='mt-md'>
          <p data-testid='wins-to-next' className='text-sm text-primary-500'>
            {t('milestones.toNext', { count: milestones.bagsToNext, tier: tier(milestones.next) })}
          </p>
          <div
            role='progressbar'
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={milestones.progress}
            aria-label={t('milestones.title')}
            className='mt-sm h-2 w-full overflow-hidden rounded-full bg-primary-500/[0.08]'
          >
            <div
              className='h-full rounded-full bg-brand-green'
              style={{ width: `${milestones.progress}%` }}
            />
          </div>
        </div>
      ) : (
        <p data-testid='wins-top-tier' className='mt-md text-sm text-primary-500'>
          {t('milestones.top', { tier: tier(milestones.current) })}
        </p>
      )}
    </section>
  );
}
