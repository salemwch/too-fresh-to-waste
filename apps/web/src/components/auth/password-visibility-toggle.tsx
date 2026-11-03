'use client';

import { useTranslations } from 'next-intl';
import { Eye, EyeOff } from 'lucide-react';

/**
 * Show / hide for a password field. In the Tab order (it was `tabIndex={-1}`,
 * so a keyboard user could not reveal what they typed), a toggle button with
 * `aria-pressed` and one fixed name, and a 44px hit area around the 16px eye
 * (DESIGN.md §5.6). Sits at the logical end of the field, so it follows the
 * text direction.
 */
export function PasswordVisibilityToggle({
  shown,
  onToggle,
  controls,
}: {
  shown: boolean;
  onToggle: () => void;
  /** The id of the input it reveals. */
  controls: string;
}) {
  // `common`, which the (auth), (merchant-onboarding) and (merchant) layouts
  // all load: the toggle is also on merchant signup and the merchant security
  // page, which do not load `auth`.
  const t = useTranslations('common');
  return (
    <button
      type='button'
      onClick={onToggle}
      aria-pressed={shown}
      aria-controls={controls}
      aria-label={t('showPassword')}
      className='absolute end-0 top-1/2 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring'
    >
      {shown ? (
        <EyeOff className='h-4 w-4' aria-hidden='true' />
      ) : (
        <Eye className='h-4 w-4' aria-hidden='true' />
      )}
    </button>
  );
}
