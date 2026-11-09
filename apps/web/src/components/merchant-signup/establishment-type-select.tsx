'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Label } from '@foodwaste/ui';
import type { EstablishmentType } from '@foodwaste/shared';

import { ESTABLISHMENT_TYPE_OPTIONS } from './establishment-types';

/** The business type picker of the merchant sign-up, prefilled from the Google listing. */
export function EstablishmentTypeSelect({
  value,
  onChange,
}: {
  value: EstablishmentType | null;
  onChange: (value: EstablishmentType) => void;
}) {
  const t = useTranslations('merchantSignup');
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const selected = ESTABLISHMENT_TYPE_OPTIONS.find(o => o.value === value);

  return (
    <div className='space-y-1.5'>
      <Label htmlFor='businessType'>{t('storeTypeLabel')}</Label>

      <div className='relative' ref={rootRef}>
        {/* Select trigger */}
        <button
          id='businessType'
          type='button'
          onClick={() => setOpen(v => !v)}
          className={`flex h-12 w-full items-center justify-between rounded-xl border bg-background px-lg text-sm transition-colors hover:bg-muted/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
            open ? 'border-primary ring-2 ring-primary/20' : 'border-input'
          }`}
        >
          {selected ? (
            <span className='flex items-center gap-2.5 text-foreground'>
              <selected.Icon className='h-4 w-4 shrink-0 text-muted-foreground' />
              {t(selected.labelKey)}
            </span>
          ) : (
            <span className='text-muted-foreground'>{t('selectTypePlaceholder')}</span>
          )}
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ${
              open ? 'rotate-180' : ''
            }`}
          />
        </button>

        {/* Dropdown list */}
        {open && (
          <div className='absolute z-50 mt-1.5 max-h-60 w-full overflow-y-auto rounded-xl border border-border bg-background shadow-lg'>
            {ESTABLISHMENT_TYPE_OPTIONS.map(({ value: optionValue, labelKey, Icon }) => {
              const isSelected = value === optionValue;
              return (
                <button
                  key={optionValue}
                  type='button'
                  onClick={() => {
                    onChange(optionValue);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center gap-md px-lg py-md text-sm transition-colors hover:bg-muted/50 ${
                    isSelected ? 'bg-primary/5 font-medium text-primary' : 'text-foreground'
                  }`}
                >
                  <Icon className='h-4 w-4 shrink-0 text-muted-foreground' />
                  <span>{t(labelKey)}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
