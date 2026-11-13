'use client';

import { useTranslations } from 'next-intl';

import type { WinsPeriod } from '@/hooks/use-merchant-wins';
import { useFormat } from '@/lib/use-format';
import type { MerchantWins } from '@/services/dashboard.service';

/**
 * The greeting and the one big number: what food headed for the bin brought
 * into the till, against the 0 it would have brought unsold. The greeting is
 * in the heading face: the handwritten face is for marketing only
 * (DESIGN.md §13.13).
 */
export function WinsHero({ data, period }: { data: MerchantWins; period: WinsPeriod }) {
  const t = useTranslations('dashboard.merchantWins');
  const fmt = useFormat();

  // Sales still being verified are in no figure yet: say so rather than "no sale".
  const verifying =
    data.unverified > 0 ? (
      <p
        role='status'
        data-testid='wins-verifying'
        className='mt-sm rounded-xl bg-warning/10 px-md py-sm text-sm text-primary-500'
      >
        {t('hero.verifying', { count: data.unverified })}
      </p>
    ) : null;

  if (data.orders === 0) {
    return (
      <section data-testid='wins-empty' className='glass rounded-2xl shadow-soft p-lg'>
        <h2 className='font-heading text-xl text-primary-500'>
          {period === 'month' ? t('hero.emptyMonth') : t('hero.emptyAll')}
        </h2>
        {verifying}
        <p className='mt-sm text-sm text-primary-500/65'>{t('hero.emptyHint')}</p>
      </section>
    );
  }

  const greetingKey = data.shopName ? period : (`${period}NoName` as const);
  return (
    <section className='glass rounded-2xl shadow-soft p-lg' aria-labelledby='wins-greeting'>
      <h2 id='wins-greeting' className='font-heading text-lg text-brand-green'>
        {t(`greeting.${greetingKey}`, { name: data.shopName ?? '', bags: data.bags })}
      </h2>
      <p className='mt-md text-sm font-semibold text-primary-500/65'>{t('hero.label')}</p>
      <p
        data-testid='wins-earned'
        className='mt-xs font-sans text-4xl font-bold tabular-nums text-brand-green'
      >
        {fmt.money(data.earned, data.currency)}
      </p>
      <p className='mt-xs text-sm text-primary-500/65'>
        {t('hero.tail', { zero: fmt.money(0, data.currency) })}
      </p>
      {verifying}
    </section>
  );
}
