'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Plus, X } from 'lucide-react';
import {
  type ApiSchemas,
  MAX_OFFER_ITEMS,
  OFFER_CATEGORY_IDS,
  OFFER_ITEM_NAME_LENGTH,
  OTHER_OFFER_ITEM,
  OfferItemSchema,
  type OfferCategoryId,
} from '@foodwaste/shared';
import { cn } from '@foodwaste/ui';

import { typedDir } from './offer-window/typed-dir';

/** One item of an offer, as the API takes it. */
export type OfferItem = ApiSchemas['OfferItemDto'];

interface OfferItemPickerProps {
  value: readonly OfferItem[];
  onChange: (items: OfferItem[]) => void;
}

const CHIP =
  'inline-flex min-h-9 items-center gap-xs rounded-full border px-md text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** Whether `items` holds `name` as an `other` item, however it is cased. */
function hasOther(items: readonly OfferItem[], name: string): boolean {
  const wanted = name.trim().toLocaleLowerCase();
  return items.some(
    item => item.id === OTHER_OFFER_ITEM && item.name?.trim().toLocaleLowerCase() === wanted,
  );
}

/**
 * What an offer holds (`OFFER_ITEM_IDS`): any of the canonical categories, and
 * any number of `other` items under the shop's own name, up to
 * `MAX_OFFER_ITEMS`. Each item is checked by `OfferItemSchema`, the rule the
 * API applies; the offer's categories follow from them on the server.
 */
export function OfferItemPicker({ value, onChange }: OfferItemPickerProps) {
  const t = useTranslations('dashboard.surpriseBag.items');
  const tItem = useTranslations('dashboard.offerItems');
  const id = useId();
  const [otherName, setOtherName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const full = value.length >= MAX_OFFER_ITEMS;

  const toggle = (category: OfferCategoryId) => {
    setError(null);
    if (value.some(item => item.id === category)) {
      onChange(value.filter(item => item.id !== category));
    } else if (full) {
      setError(t('tooMany', { max: MAX_OFFER_ITEMS }));
    } else {
      onChange([...value, { id: category }]);
    }
  };

  const addOther = () => {
    const parsed = OfferItemSchema.safeParse({ id: OTHER_OFFER_ITEM, name: otherName });
    if (!parsed.success) {
      setError(t('nameLength'));
      return;
    }
    // The schema holds an `other` item to a name, so one is there.
    const name = parsed.data.name ?? '';
    if (hasOther(value, name)) {
      setError(t('duplicate'));
      return;
    }
    if (full) {
      setError(t('tooMany', { max: MAX_OFFER_ITEMS }));
      return;
    }
    setError(null);
    setOtherName('');
    onChange([...value, { id: OTHER_OFFER_ITEM, name }]);
  };

  const others = value.filter(item => item.id === OTHER_OFFER_ITEM);

  return (
    <fieldset className='space-y-sm' aria-describedby={`${id}-hint`}>
      <legend className='block text-xs font-semibold text-slate-700'>{t('label')}</legend>
      <p id={`${id}-hint`} className='text-xs text-slate-500'>
        {t('hint')}
      </p>
      <div className='flex flex-wrap gap-xs'>
        {OFFER_CATEGORY_IDS.map(category => {
          const selected = value.some(item => item.id === category);
          return (
            <button
              key={category}
              type='button'
              aria-pressed={selected}
              onClick={() => toggle(category)}
              className={cn(
                CHIP,
                selected
                  ? 'border-primary bg-primary text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-primary/40',
              )}
            >
              {selected && <Check className='h-3 w-3' aria-hidden='true' />}
              {tItem(category)}
            </button>
          );
        })}
        {others.map(item => (
          <span key={item.name} className={cn(CHIP, 'border-primary bg-primary text-white')}>
            {item.name}
            <button
              type='button'
              aria-label={t('remove', { name: item.name ?? '' })}
              onClick={() => {
                setError(null);
                onChange(value.filter(other => other !== item));
              }}
              className='rounded-full p-xxs hover:bg-white/20'
            >
              <X className='h-3 w-3' aria-hidden='true' />
            </button>
          </span>
        ))}
      </div>
      <div className='flex items-end gap-sm'>
        <div className='flex-1 space-y-xs'>
          <label htmlFor={`${id}-other`} className='block text-xs text-slate-600'>
            {tItem(OTHER_OFFER_ITEM)} - {t('otherName')}
          </label>
          <input
            id={`${id}-other`}
            value={otherName}
            dir={typedDir(otherName)}
            maxLength={OFFER_ITEM_NAME_LENGTH.max}
            placeholder={t('otherPlaceholder')}
            onChange={e => setOtherName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addOther();
              }
            }}
            {...(error ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` } : {})}
            className='w-full rounded-lg border border-slate-200 bg-slate-50 px-md py-sm text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary'
          />
        </div>
        <button
          type='button'
          onClick={addOther}
          className='flex h-9 items-center gap-xs rounded-lg border border-slate-200 bg-white px-md text-xs font-semibold text-slate-700 hover:bg-slate-100'
        >
          <Plus className='h-3 w-3' aria-hidden='true' />
          {t('add')}
        </button>
      </div>
      {error && (
        <p id={`${id}-error`} role='alert' className='text-xs text-red-600'>
          {error}
        </p>
      )}
    </fieldset>
  );
}
