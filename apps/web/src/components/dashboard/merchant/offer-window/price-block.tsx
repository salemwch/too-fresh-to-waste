'use client';

import type { ChangeEvent, ReactNode } from 'react';
import { useTranslations } from 'next-intl';

import { MISSING_VALUE, useFormat } from '@/lib/use-format';

import { DISCOUNT_CHIPS } from './offer-price';

const INPUT =
  'h-11 w-full rounded-md border border-input bg-background px-sm text-md tabular-nums text-slate-900 focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring md:text-base';

const CHIP =
  'h-9 min-w-0 rounded-full border text-xs font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40';
const CHIP_REST = 'border-input bg-background text-slate-700 hover:border-primary';
const CHIP_PICKED = 'border-primary bg-primary text-primary-foreground';

interface PriceBlockProps {
  /** The prefix of the block's element ids (the form's `useId`). */
  idPrefix: string;
  /** The original value's label, in the form's own words. */
  valueLabel: string;
  /** Beside the label: the form's own limit ("max 100 TND"). */
  valueHint?: string;
  value: string;
  onValueChange: (event: ChangeEvent<HTMLInputElement>) => void;
  /** The chip picked; null for none (a stored price no chip gives). */
  percent: number | null;
  onPercentChange: (percent: number) => void;
  /** The original value and what the customer pays, as numbers; null while either is not one. */
  originalPrice: number | null;
  customerPrice: number | null;
  /** Said under the chips when no chip is picked but a price is kept. */
  keptNote?: string;
  disabled?: boolean;
  /** What the form adds under it: the value promise, the price guidance. */
  children?: ReactNode;
}

/**
 * Both offer forms' price (DESIGN.md §13.21): the original value, one chip per
 * discount an offer may give, and what the customer pays and saves, worked
 * out. The block only shows; each form keeps its own price state and sends it.
 */
export function PriceBlock({
  idPrefix,
  valueLabel,
  valueHint,
  value,
  onValueChange,
  percent,
  onPercentChange,
  originalPrice,
  customerPrice,
  keptNote,
  disabled = false,
  children,
}: PriceBlockProps) {
  const t = useTranslations('dashboard.offerWindow');
  const fmt = useFormat();
  const valueId = `${idPrefix}-original`;
  const discountId = `${idPrefix}-discount`;
  const saving =
    originalPrice !== null && customerPrice !== null
      ? Number.parseFloat((originalPrice - customerPrice).toFixed(3))
      : null;

  return (
    <div className='space-y-sm'>
      <div className='space-y-xs'>
        <div className='flex items-baseline justify-between gap-sm'>
          <label htmlFor={valueId} className='text-xs font-semibold text-slate-700'>
            {valueLabel}
          </label>
          {valueHint && <span className='text-xs text-slate-500'>{valueHint}</span>}
        </div>
        <input
          id={valueId}
          type='text'
          inputMode='decimal'
          autoComplete='off'
          value={value}
          onChange={onValueChange}
          disabled={disabled}
          className={INPUT}
        />
      </div>

      <div className='space-y-xs'>
        <p id={discountId} className='text-xs font-semibold text-slate-700'>
          {t('discount')}
        </p>
        <div role='group' aria-labelledby={discountId} className='grid grid-cols-6 gap-xs'>
          {DISCOUNT_CHIPS.map(chip => (
            <button
              key={chip}
              type='button'
              aria-pressed={percent === chip}
              disabled={disabled}
              onClick={() => onPercentChange(chip)}
              className={`${CHIP} ${percent === chip ? CHIP_PICKED : CHIP_REST}`}
            >
              {t('chip', { percent: chip })}
            </button>
          ))}
        </div>
        {/* The chips are the whole allowed range, so only a kept price needs a line. */}
        {percent === null && keptNote && <p className='text-xs text-slate-500'>{keptNote}</p>}
      </div>

      <div
        aria-live='polite'
        className='flex items-center justify-between gap-sm rounded-lg bg-primary-50 p-sm'
      >
        <div className='min-w-0'>
          <p className='text-xs text-slate-600'>{t('customerPays')}</p>
          <p className='text-xl font-bold tabular-nums text-brand-green'>
            {customerPrice === null ? MISSING_VALUE : fmt.money(customerPrice, 'TND')}
          </p>
        </div>
        {saving !== null && saving > 0 && (
          <p className='text-end text-xs text-slate-600'>
            {t('saves', { amount: fmt.money(saving, 'TND') })}
          </p>
        )}
      </div>

      {children}
    </div>
  );
}
