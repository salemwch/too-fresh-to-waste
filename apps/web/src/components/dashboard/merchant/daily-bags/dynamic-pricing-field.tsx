'use client';

import { useCallback, useId } from 'react';
import { useTranslations } from 'next-intl';
import {
  discountPercentOf,
  type DynamicPriceLevelsResult,
  type DynamicPricingRefusal,
} from '@foodwaste/shared';

import { Switch } from '@/components/ui/switch';
import { useFormat } from '@/lib/use-format';

import { DiscountChips } from '../offer-window/discount-chips';
import { DISCOUNT_CHIPS } from '../offer-window/offer-price';
import type { DynamicPricingSetting } from './bag-listing-form-state';

interface DynamicPricingFieldProps {
  value: DynamicPricingSetting;
  onChange: (next: DynamicPricingSetting) => void;
  /** The five levels of the typed prices (`dynamicLevelsOf`), or why there are none. */
  levels: DynamicPriceLevelsResult;
  /** The prices as typed, for the bag's own discount a refusal names; null while not a price. */
  originalPrice: number | null;
  customerPrice: number | null;
  disabled?: boolean;
}

/**
 * What a refusal of `dynamicPriceLevels` says, in the form's language: the
 * preview's line and the form's error on Save are the same words. The bag's
 * own discount is named when the deepest one is not deeper than it.
 */
export function useDynamicRefusalCopy(): (
  reason: DynamicPricingRefusal,
  originalPrice: number | null,
  customerPrice: number | null,
) => string {
  const t = useTranslations('dashboard.bagListings.form.dynamic');
  return useCallback(
    (reason, originalPrice, customerPrice) =>
      reason === 'deepest_not_deeper'
        ? t('refusal.deepest_not_deeper', {
            // Not deeper is only reached with both prices typed (`dynamicPriceLevels`).
            percent:
              originalPrice === null || customerPrice === null
                ? 0
                : discountPercentOf(originalPrice, customerPrice),
          })
        : t(`refusal.${reason}`),
    [t],
  );
}

/**
 * The bag's dynamic pricing, under the price block (owner, 2026-12-06): a
 * switch, off by default, with one line saying when the price moves; switched
 * on, the deepest discount (the price block's chips) and the five prices the
 * server's sweep would step through, or why the setup cannot be priced.
 */
export function DynamicPricingField({
  value,
  onChange,
  levels,
  originalPrice,
  customerPrice,
  disabled = false,
}: DynamicPricingFieldProps) {
  const t = useTranslations('dashboard.bagListings.form.dynamic');
  const chipCopy = useTranslations('dashboard.offerWindow');
  const fmt = useFormat();
  const refusalCopy = useDynamicRefusalCopy();
  const id = useId();
  // A stored deepest discount no chip gives (another app's) stays as stored, no chip pressed.
  const picked = DISCOUNT_CHIPS.includes(value.deepestDiscount) ? value.deepestDiscount : null;

  return (
    <div className='space-y-sm border-t border-slate-200 pt-sm'>
      <div className='flex items-start justify-between gap-md'>
        <div className='min-w-0'>
          <p id={`${id}-label`} className='text-sm font-semibold text-slate-900'>
            {t('title')}
          </p>
          <p id={`${id}-hint`} className='text-xs text-slate-600 mt-xxs'>
            {t('hint')}
          </p>
        </div>
        <Switch
          checked={value.enabled}
          onCheckedChange={enabled => onChange({ ...value, enabled })}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-hint`}
          disabled={disabled}
        />
      </div>

      {value.enabled && (
        <>
          {/* The label beside the chips from `xl`, so the window still fits 1280 x 650. */}
          <div className='flex flex-col gap-xs xl:flex-row xl:items-center'>
            <p id={`${id}-deepest`} className='shrink-0 text-xs font-semibold text-slate-700'>
              {t('deepest')}
            </p>
            <div className='min-w-0 flex-1'>
              <DiscountChips
                labelledBy={`${id}-deepest`}
                value={picked}
                onChange={deepestDiscount => onChange({ ...value, deepestDiscount })}
                disabled={disabled}
              />
            </div>
          </div>

          <div aria-live='polite'>
            {levels.ok ? (
              <ol aria-label={t('levels')} className='grid grid-cols-3 gap-xs xl:grid-cols-5'>
                {levels.levels.map((level, index) => (
                  // Five levels in a fixed order; a held level repeats the price before it.
                  <li
                    key={index}
                    className='min-w-0 rounded-md bg-slate-50 px-xxs py-xxs text-center'
                  >
                    <span className='block text-xs font-semibold tabular-nums text-slate-900 break-words'>
                      {fmt.money(level.price, 'TND')}
                    </span>
                    <span className='block text-xs tabular-nums text-slate-600'>
                      {chipCopy('chip', { percent: level.discountPercent })}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p
                className={
                  levels.reason === 'invalid_price'
                    ? 'text-xs text-slate-600'
                    : 'text-xs text-red-700'
                }
              >
                {refusalCopy(levels.reason, originalPrice, customerPrice)}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
