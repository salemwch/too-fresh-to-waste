'use client';

import { useTranslations } from 'next-intl';
import { CircleAlert } from 'lucide-react';
import { Input, Label } from '@foodwaste/ui';

/**
 * "Current password" before a change to the account's security: turning two-step
 * on, signing devices out. One field for every place that asks again.
 *
 * The web knows how an account signs in (`authProvider`) but not whether a
 * social account also has a password, which the API asks for whenever there is
 * one (`accountPasswordOf`). An account expected to have one is labelled plainly
 * (`required`); otherwise the field reads as optional, with a hint: empty is
 * right for an account that has none, which then needs a recent sign-in.
 * Whether an empty try is refused before sending is the caller's rule.
 *
 * The value lives in the caller's state only, which clears it after each try.
 */
export function CurrentPasswordField({
  id,
  value,
  onChange,
  required,
  error,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** The account is expected to have a password: the plain label, no hint. */
  required: boolean;
  /** What is wrong with it, said under the field; '' for nothing. */
  error: string;
}) {
  const t = useTranslations('dashboard.twoStep');
  const errorId = `${id}-error`;
  return (
    <div className='space-y-xs'>
      <Label htmlFor={id}>{required ? t('passwordLabel') : t('passwordOptionalLabel')}</Label>
      {!required && <p className='text-sm text-muted-foreground'>{t('passwordOptionalHint')}</p>}
      <Input
        id={id}
        type='password'
        value={value}
        onChange={event => onChange(event.target.value)}
        autoComplete='current-password'
        className='h-11 text-md md:text-base aria-[invalid=true]:border-destructive'
        {...(error ? ({ 'aria-invalid': true, 'aria-describedby': errorId } as const) : {})}
      />
      {error && (
        <p id={errorId} className='flex items-start gap-xs text-sm text-error'>
          <CircleAlert className='mt-xxs size-4 shrink-0' aria-hidden='true' />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}
