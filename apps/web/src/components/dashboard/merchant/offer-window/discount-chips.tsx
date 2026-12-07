'use client';

import { useTranslations } from 'next-intl';

import { DISCOUNT_CHIPS } from './offer-price';

const CHIP =
  'h-9 min-w-0 rounded-full border text-xs font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40';
const CHIP_REST = 'border-input bg-background text-slate-700 hover:border-primary';
const CHIP_PICKED = 'border-primary bg-primary text-primary-foreground';

interface DiscountChipsProps {
  /** The id of the visible label that names the group. */
  labelledBy: string;
  /** The chip picked; null for none (a stored value no chip gives). */
  value: number | null;
  onChange: (percent: number) => void;
  disabled?: boolean;
}

/**
 * One toggle per discount an offer may give, -40 to -90 % (DESIGN.md §13.21):
 * the price block's discount and the bag's deepest discount pick from the
 * same row, so the two can never offer different steps.
 */
export function DiscountChips({
  labelledBy,
  value,
  onChange,
  disabled = false,
}: DiscountChipsProps) {
  const t = useTranslations('dashboard.offerWindow');
  return (
    <div role='group' aria-labelledby={labelledBy} className='grid grid-cols-6 gap-xs'>
      {DISCOUNT_CHIPS.map(chip => (
        <button
          key={chip}
          type='button'
          aria-pressed={value === chip}
          disabled={disabled}
          onClick={() => onChange(chip)}
          className={`${CHIP} ${value === chip ? CHIP_PICKED : CHIP_REST}`}
        >
          {t('chip', { percent: chip })}
        </button>
      ))}
    </div>
  );
}
