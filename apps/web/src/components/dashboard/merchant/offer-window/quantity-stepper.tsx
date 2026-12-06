'use client';

import { Minus, Plus } from 'lucide-react';

import { cn } from '@/lib/utils';

import { stepQuantity } from './quantity';

/** The stepper's two heights (DESIGN.md §13.20): 44px, and 36px for the dense per-day row. */
const SIZE = {
  md: { button: 'size-11', box: 'w-12' },
  sm: { button: 'size-9', box: 'w-10' },
} as const;

const BOX =
  'border-x border-input bg-background text-center text-md font-semibold tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-ring disabled:cursor-not-allowed md:text-base';

const BUTTON =
  'flex shrink-0 items-center justify-center bg-slate-50 text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40';

interface QuantityStepperProps {
  /** The number as typed: it stays text until the form sends it. */
  value: string;
  onChange: (value: string) => void;
  min: number;
  max: number;
  /** The box's name ("Bags each day", "Bags on Monday"). */
  label: string;
  decreaseLabel: string;
  increaseLabel: string;
  size?: keyof typeof SIZE;
  disabled?: boolean;
}

/**
 * `[−] [n] [+]` (DESIGN.md §13.20): one step at a time, or typed. A text box
 * that keeps digits only, never `type="number"` (no spin arrows, no wheel). −
 * is at the start and + at the end by flex order alone, so Arabic mirrors
 * it. The bounds are the form's own validation; a button at its bound is
 * disabled.
 */
export function QuantityStepper({
  value,
  onChange,
  min,
  max,
  label,
  decreaseLabel,
  increaseLabel,
  size = 'md',
  disabled = false,
}: QuantityStepperProps) {
  const current = Number(value.trim());
  const whole = value.trim() !== '' && Number.isInteger(current);
  const sizes = SIZE[size];
  return (
    <div
      className={cn(
        'inline-flex shrink-0 items-stretch overflow-hidden rounded-md border border-input bg-background',
        disabled && 'opacity-60',
      )}
    >
      <button
        type='button'
        onClick={() => onChange(stepQuantity(value, -1, min, max))}
        disabled={disabled || (whole && current <= min)}
        aria-label={decreaseLabel}
        className={cn(BUTTON, sizes.button)}
      >
        <Minus className='size-4' aria-hidden='true' />
      </button>
      <input
        type='text'
        inputMode='numeric'
        autoComplete='off'
        value={value}
        maxLength={String(max).length}
        disabled={disabled}
        aria-label={label}
        onChange={event => onChange(event.target.value.replaceAll(/\D/g, ''))}
        // Not through `cn`: tailwind-merge reads this app's `text-md` as a colour and drops it.
        className={`${BOX} ${sizes.box}`}
      />
      <button
        type='button'
        onClick={() => onChange(stepQuantity(value, 1, min, max))}
        disabled={disabled || (whole && current >= max)}
        aria-label={increaseLabel}
        className={cn(BUTTON, sizes.button)}
      >
        <Plus className='size-4' aria-hidden='true' />
      </button>
    </div>
  );
}
