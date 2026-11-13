'use client';

import { useTranslations } from 'next-intl';

import type { WinsPeriod } from '@/hooks/use-merchant-wins';
import { useFormat } from '@/lib/use-format';
import type { MerchantWins } from '@/services/dashboard.service';

function Tile({
  label,
  value,
  testId,
  children,
}: {
  label: string;
  value: string;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <div className='glass rounded-2xl shadow-soft p-lg'>
      <p className='text-sm font-semibold text-primary-500/65'>{label}</p>
      <p data-testid={testId} className='mt-xs text-3xl font-bold tabular-nums text-primary-500'>
        {value}
      </p>
      <div className='mt-xs space-y-xxs text-sm text-primary-500/65'>{children}</div>
    </div>
  );
}

/**
 * Three proofs under the big number: the shop value of the food (its price
 * before the discount, a value and never called earnings), the commission
 * that never left the merchant's pocket, and the customers it won. Since
 * joining, everyone ordered a first time, so that line says "once" instead;
 * a line with nobody in it is left out.
 */
export function WinsTiles({ data, period }: { data: MerchantWins; period: WinsPeriod }) {
  const t = useTranslations('dashboard.merchantWins');
  const fmt = useFormat();

  return (
    <div className='grid grid-cols-1 gap-lg md:grid-cols-3'>
      <Tile
        label={t('shopValue.label')}
        value={fmt.money(data.shopValue, data.currency)}
        testId='wins-shop-value'
      >
        <p>{t('shopValue.hint', { bags: data.bags })}</p>
      </Tile>
      <Tile
        label={t('commission.label')}
        value={fmt.money(0, data.currency)}
        testId='wins-commission'
      >
        <p>{t('commission.hint')}</p>
      </Tile>
      <Tile
        label={t('customers.label')}
        value={fmt.decimal(data.customers.total, 0)}
        testId='wins-customers'
      >
        {data.customers.firstTime > 0 && (
          <p>
            {t(period === 'all' ? 'customers.once' : 'customers.firstTime', {
              count: data.customers.firstTime,
            })}
          </p>
        )}
        {data.customers.returning > 0 && (
          <p>{t('customers.returning', { count: data.customers.returning })}</p>
        )}
        <p>
          {data.rating
            ? t('customers.rating', {
                average: fmt.decimal(data.rating.average, 1),
                count: data.rating.count,
              })
            : t('customers.noRating')}
        </p>
      </Tile>
    </div>
  );
}
