'use client';

import { cn } from '@foodwaste/ui';

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** The visible label's id; the switch has no text of its own. */
  'aria-labelledby': string;
  'aria-describedby'?: string;
  disabled?: boolean;
}

/**
 * An on / off control (`role="switch"`), the `bg-input` toggle DESIGN.md
 * already counts. The knob sits at the start or the end of the track by flex
 * alignment, so it moves the right way in RTL with no transform.
 */
export function Switch({ checked, onCheckedChange, disabled = false, ...aria }: SwitchProps) {
  return (
    <button
      type='button'
      role='switch'
      aria-checked={checked}
      {...(disabled ? { 'aria-disabled': true } : {})}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
        'disabled:pointer-events-none disabled:opacity-50',
        checked ? 'justify-end bg-primary' : 'justify-start bg-input',
      )}
      {...aria}
    >
      {/* Raised at rest; flat when disabled (DESIGN.md §12). */}
      <span className={cn('block size-4 rounded-full bg-background', !disabled && 'shadow-sm')} />
    </button>
  );
}
