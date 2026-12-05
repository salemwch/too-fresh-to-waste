'use client';

import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CircleCheck, Receipt } from 'lucide-react';

import { useCommissionStatement } from '@/hooks/use-merchant-dashboard';
import { FailureReference } from '@/components/failure-reference';
import { formatMoney } from '@/lib/format';
import { useFailureCopy } from '@/lib/use-failure-copy';

/**
 * The merchant's commission, in the shape a merchant already understands.
 *
 * ## Why it reads the way it does
 *
 * Commission is a loss, and losses are felt harder than the equivalent gain.
 * The design brief is therefore the opposite of the admin view: nothing here
 * may read as a deduction, a warning, or a debt notice.
 *
 * Three decisions follow from that:
 *
 * 1. **The month leads, not the balance.** Sold / commission / received is
 *    identical to any ordinary commission statement and reconciles to the flat
 *    rate. The per-order lumpiness is a payout detail and does not belong in
 *    the headline.
 * 2. **The outstanding balance is stated plainly and never coloured.** A red
 *    number next to "commission to settle" turns a bookkeeping line into an
 *    accusation. It is muted text, below the fold of the card.
 * 3. **"Full price on N orders" is shown because it is the true part of the
 *    pitch.** It is a count from the ledger, not a marketing claim.
 *
 * The word "settle" is used throughout - never "deducted", "withheld", "taken"
 * or "owed".
 */
export function CommissionCard() {
  const t = useTranslations('dashboard.commission');
  const locale = useLocale();
  const failureCopy = useFailureCopy();
  const { data, isLoading, isError, error } = useCommissionStatement();

  const ratePercent = useMemo(() => (data ? Math.round(data.rate * 100) : null), [data]);

  /*
   * The query used to be disabled under "All locations", and a disabled query
   * reports `isPending` forever - so the card showed this skeleton and never
   * anything else. It now always runs (the backend has an all-locations
   * statement), so a skeleton here really does mean "loading".
   */
  if (isLoading) {
    return (
      <div
        data-testid='commission-card-skeleton'
        className='glass rounded-2xl shadow-soft h-[196px] animate-pulse bg-white/30'
      />
    );
  }

  if (isError || !data) {
    const { message, reference } = failureCopy(isError ? error : null, t('error'));
    return (
      <div className='glass rounded-2xl shadow-soft p-lg'>
        <p className='text-sm text-primary-500/65'>{message}</p>
        <FailureReference reference={reference} />
      </div>
    );
  }

  // No sales this month is not an error and not an empty state to apologise
  // for - it is simply a month that has not started yet.
  const hasActivity = data.sales > 0;

  return (
    <div className='glass rounded-2xl shadow-soft p-lg'>
      <div className='flex items-center gap-sm mb-md'>
        <div className='h-10 w-10 rounded-xl bg-primary-500/[0.08] grid place-items-center text-primary-500 shrink-0'>
          {/* Decorative - the card title carries the meaning. */}
          <Receipt size={18} aria-hidden='true' />
        </div>
        <div className='min-w-0'>
          <div className='font-heading text-lg text-primary-500 leading-tight'>{t('title')}</div>
          <p className='text-xs text-primary-500/65 mt-xxs'>{t('subtitle')}</p>
        </div>
      </div>

      {hasActivity ? (
        <>
          {/*
            The three lines a merchant reconciles against. `received` is the
            largest and last because it is the number they actually care about.
          */}
          <dl className='space-y-sm'>
            <div className='flex items-baseline justify-between gap-sm'>
              <dt className='text-sm text-primary-500/65'>{t('sold')}</dt>
              <dd className='font-mono text-sm tabular-nums text-primary-500'>
                {formatMoney(locale, data.sales)}
              </dd>
            </div>

            <div className='flex items-baseline justify-between gap-sm'>
              <dt className='text-sm text-primary-500/65'>
                {ratePercent != null
                  ? t('commissionWithRate', { rate: ratePercent })
                  : t('commission')}
              </dt>
              <dd className='font-mono text-sm tabular-nums text-primary-500/65'>
                {formatMoney(locale, data.commission)}
              </dd>
            </div>

            <div className='border-t border-primary-500/10 pt-sm flex items-baseline justify-between gap-sm'>
              <dt className='text-sm font-semibold text-primary-500'>{t('received')}</dt>
              <dd className='font-mono text-xl font-bold tabular-nums text-primary-500'>
                {formatMoney(locale, data.received)}
              </dd>
            </div>
          </dl>

          {data.fullPriceOrders > 0 && (
            <p className='mt-md flex items-center gap-xs text-xs text-primary-500/65'>
              <CircleCheck size={14} aria-hidden='true' className='shrink-0 text-primary-500/40' />
              {t('fullPriceOrders', { count: data.fullPriceOrders })}
            </p>
          )}

          {/*
            Outstanding balance. Deliberately last, muted, and uncoloured - see
            the component note. It is a fact, not a warning.
          */}
          {data.commissionDue > 0 && (
            <p className='mt-xs text-xs text-primary-500/50'>
              {t('toSettle', { amount: formatMoney(locale, data.commissionDue) })}
            </p>
          )}

          {/*
            Under "All locations" the total above spans several shops. Naming
            each one keeps the sum from hiding which location carries the
            balance. One location needs no breakdown - it would repeat the line.
          */}
          {data.dueByEstablishment.length > 1 && (
            <dl
              aria-label={t('toSettleByLocation')}
              className='mt-xs space-y-xxs text-xs text-primary-500/50'
            >
              {data.dueByEstablishment.map(row => (
                <div
                  key={row.establishmentId}
                  className='flex items-baseline justify-between gap-sm'
                >
                  <dt className='truncate'>{row.name}</dt>
                  <dd className='font-mono tabular-nums shrink-0'>
                    {formatMoney(locale, row.amount)}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </>
      ) : (
        <p className='text-sm text-primary-500/65'>{t('noActivity')}</p>
      )}
    </div>
  );
}
