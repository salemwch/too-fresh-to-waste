'use client';

import { useEffect, useRef, useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Label } from '@foodwaste/ui';

import { Skeleton } from '@/components/ui/skeleton';

import { formatTunisianNumber } from './signup-phone';

const ERROR_ID = 'phone-error';

/**
 * The business phone. When the Google listing shows one, it is shown as a
 * line with "Change number" instead of a field, so the merchant only confirms
 * it; without one, or after "Change number" or a refusal, it is the field.
 */
export function PhoneField({
  value,
  onChange,
  listingDigits,
  loading,
  error,
}: {
  /** The eight national digits. */
  value: string;
  onChange: (digits: string) => void;
  /** The listing's number, when it shows a Tunisian one. */
  listingDigits: string | null;
  /** The listing's number is still being read. */
  loading: boolean;
  error: string;
}) {
  const t = useTranslations('merchantSignup');
  const [editing, setEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const focusOnEdit = useRef(false);

  useEffect(() => {
    if (editing && focusOnEdit.current) {
      focusOnEdit.current = false;
      inputRef.current?.focus();
    }
  }, [editing]);

  if (loading && value === '') {
    return (
      <div className='space-y-sm' aria-busy='true'>
        <Label htmlFor='phone'>{t('phoneLabel')}</Label>
        <Skeleton className='h-11 w-full rounded-xl sm:h-12' />
      </div>
    );
  }

  if (!editing && !error && listingDigits !== null && value === listingDigits) {
    return (
      <div className='space-y-sm'>
        <p className='text-sm font-medium leading-none'>{t('phoneLabel')}</p>
        <div className='flex h-11 items-center justify-between gap-md rounded-xl border border-input bg-secondary/50 px-md sm:h-12'>
          <span dir='ltr' className='text-sm text-foreground'>
            {formatTunisianNumber(value)}
          </span>
          <button
            type='button'
            onClick={() => {
              focusOnEdit.current = true;
              setEditing(true);
            }}
            className='inline-flex min-h-6 items-center text-sm font-medium text-primary hover:text-primary/80'
          >
            {t('changePhone')}
          </button>
        </div>
        <p className='text-xs text-muted-foreground sm:text-sm'>{t('phoneFromListing')}</p>
      </div>
    );
  }

  return (
    <div className='space-y-sm'>
      <Label htmlFor='phone'>{t('phoneLabel')}</Label>
      <div
        dir='ltr'
        className={`flex h-11 overflow-hidden rounded-xl border bg-secondary/50 sm:h-12 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 ${error ? 'border-destructive' : 'border-input'}`}
      >
        <span className='flex items-center border-e border-input bg-muted px-md text-sm font-medium text-muted-foreground select-none'>
          +216
        </span>
        <input
          ref={inputRef}
          id='phone'
          type='tel'
          inputMode='numeric'
          placeholder='XX XXX XXX'
          className='flex-1 bg-transparent px-md text-sm outline-none'
          value={value}
          onChange={e => onChange(e.target.value.replace(/\D/g, ''))}
          maxLength={8}
          autoComplete='tel-national'
          required
          {...(error ? { 'aria-invalid': true, 'aria-describedby': ERROR_ID } : {})}
        />
      </div>
      {error && (
        <div
          id={ERROR_ID}
          role='alert'
          className='flex items-center gap-sm rounded-lg border border-destructive/30 bg-destructive/5 px-md py-2.5 text-sm text-destructive'
        >
          <CircleAlert className='h-4 w-4 shrink-0' aria-hidden='true' />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}
