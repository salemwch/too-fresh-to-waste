'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CircleAlert } from 'lucide-react';

import { FailureReference } from '@/components/failure-reference';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { useBagListingChange } from '@/hooks/use-daily-bags';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat, MISSING_VALUE } from '@/lib/use-format';
import type { BagListing, BagSuggestionListing } from '@/services/availability.service';

import {
  DESCRIPTION_LENGTH,
  NAME_LENGTH,
  WEEKDAYS,
  bodyOf,
  formError,
  formOf,
  formOfSuggestion,
  typedOriginalPrice,
  type BagForm,
  type Weekday,
} from './bag-listing-form-state';
import { MAX_DAY_QUANTITY } from './day-actions';

interface BagListingFormProps {
  establishmentId: string;
  /** The bag to change; null sets up a new one. */
  listing: BagListing | null;
  /** A new bag filled from a suggested offer (`listing` null); its categories go with it. */
  suggested?: BagSuggestionListing;
  onClose: () => void;
}

const INPUT =
  'w-full h-11 rounded-md border border-input bg-background px-sm text-md md:text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary';
const LABEL = 'block text-xs font-semibold text-slate-700';

/**
 * Setting up or changing one Surprise Bag: its name and text, its price and
 * the value promise, when it goes on sale and is collected, its week, and the
 * automatic switch (off unless the merchant turns it on). Mounted only while
 * open, so each opening starts from the bag as stored.
 */
export function BagListingForm({
  establishmentId,
  listing,
  suggested,
  onClose,
}: BagListingFormProps) {
  const t = useTranslations('dashboard.bagListings.form');
  const fmt = useFormat();
  const failureCopy = useFailureCopy();
  const id = useId();
  const [form, setForm] = useState<BagForm>(() =>
    listing === null && suggested ? formOfSuggestion(suggested) : formOf(listing),
  );
  const [error, setError] = useState<{ message: string; reference: string | null } | null>(null);
  const change = useBagListingChange(establishmentId);

  const set = <K extends keyof BagForm>(key: K, value: BagForm[K]) =>
    setForm(current => ({ ...current, [key]: value }));
  const setDay = (day: Weekday, patch: Partial<BagForm['weekly'][Weekday]>) =>
    setForm(current => ({
      ...current,
      weekly: { ...current.weekly, [day]: { ...current.weekly[day], ...patch } },
    }));

  const title =
    listing === null
      ? t('titleNew')
      : listing.status === 'setup_needed'
        ? t('titleFinish')
        : t('titleEdit');
  const promisedPrice = typedOriginalPrice(form);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const invalid = formError(form, listing);
    if (invalid) {
      setError({ message: t(`errors.${invalid}`), reference: null });
      return;
    }
    setError(null);
    const body = bodyOf(form);
    change.mutate(
      listing === null
        ? {
            action: 'create',
            body: suggested ? { ...body, categories: suggested.categories } : body,
          }
        : { action: 'update', listingId: listing.id, body },
      {
        onSuccess: onClose,
        onError: failure => setError(failureCopy(failure, t('errors.failed'))),
      },
    );
  };

  const field = (name: string) => `${id}-${name}`;

  return (
    <Dialog open onOpenChange={open => (open || change.isPending ? undefined : onClose())}>
      <DialogContent className='max-h-[90vh] overflow-y-auto' closeDisabled={change.isPending}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('intro')}</DialogDescription>
        </DialogHeader>

        <form id={field('form')} onSubmit={submit} noValidate className='space-y-md'>
          <div className='space-y-xs'>
            <label htmlFor={field('name')} className={LABEL}>
              {t('name')}
            </label>
            <input
              id={field('name')}
              value={form.name}
              maxLength={NAME_LENGTH.max}
              onChange={e => set('name', e.target.value)}
              aria-describedby={field('name-hint')}
              className={INPUT}
            />
            <p id={field('name-hint')} className='text-xs text-slate-500'>
              {t('nameHint')}
            </p>
          </div>

          <div className='space-y-xs'>
            <label htmlFor={field('description')} className={LABEL}>
              {t('description')}
            </label>
            <textarea
              id={field('description')}
              value={form.description}
              maxLength={DESCRIPTION_LENGTH.max}
              rows={3}
              onChange={e => set('description', e.target.value)}
              aria-describedby={field('description-hint')}
              className={`${INPUT} h-auto min-h-[80px] py-xs resize-none`}
            />
            <p id={field('description-hint')} className='text-xs text-slate-500'>
              {t('descriptionHint', { count: form.description.trim().length })}
            </p>
          </div>

          <div className='grid grid-cols-2 gap-md'>
            <div className='space-y-xs'>
              <label htmlFor={field('original')} className={LABEL}>
                {t('originalPrice')}
              </label>
              <input
                id={field('original')}
                inputMode='decimal'
                value={form.originalPrice}
                onChange={e => set('originalPrice', e.target.value)}
                className={INPUT}
              />
            </div>
            <div className='space-y-xs'>
              <label htmlFor={field('discounted')} className={LABEL}>
                {t('discountedPrice')}
              </label>
              <input
                id={field('discounted')}
                inputMode='decimal'
                value={form.discountedPrice}
                onChange={e => set('discountedPrice', e.target.value)}
                aria-describedby={field('price-hint')}
                className={INPUT}
              />
            </div>
          </div>
          <p id={field('price-hint')} className='text-xs text-slate-500'>
            {t('priceHint')}
          </p>

          <label className='flex items-start gap-sm rounded-lg bg-slate-50 p-sm'>
            <input
              type='checkbox'
              checked={form.acceptPromise}
              onChange={e => set('acceptPromise', e.target.checked)}
              className='mt-xxs h-4 w-4 shrink-0 accent-primary'
            />
            <span className='text-xs text-slate-700'>
              {t('valuePromise', {
                price: promisedPrice === null ? MISSING_VALUE : fmt.money(promisedPrice, 'TND'),
              })}
            </span>
          </label>

          <div className='grid grid-cols-3 gap-sm'>
            {(
              [
                ['saleTime', 'sale'],
                ['pickupStart', 'start'],
                ['pickupEnd', 'end'],
              ] as const
            ).map(([key, name]) => (
              <div key={key} className='space-y-xs'>
                <label htmlFor={field(name)} className={LABEL}>
                  {t(key)}
                </label>
                <input
                  id={field(name)}
                  type='time'
                  value={form[key]}
                  onChange={e => set(key, e.target.value)}
                  className={INPUT}
                />
              </div>
            ))}
          </div>

          <fieldset className='space-y-sm'>
            <legend className={LABEL}>{t('week')}</legend>
            <p className='text-xs text-slate-500'>{t('weekHint')}</p>
            <ul className='space-y-xs'>
              {WEEKDAYS.map(day => {
                const dayName = t(`days.${day}`);
                return (
                  <li key={day} className='flex items-center justify-between gap-sm'>
                    <label className='flex items-center gap-sm text-sm text-slate-700'>
                      <input
                        type='checkbox'
                        checked={form.weekly[day].enabled}
                        onChange={e => setDay(day, { enabled: e.target.checked })}
                        className='h-4 w-4 accent-primary'
                      />
                      {dayName}
                    </label>
                    <input
                      type='number'
                      min={1}
                      max={MAX_DAY_QUANTITY}
                      inputMode='numeric'
                      aria-label={t('dayQuantity', { day: dayName })}
                      disabled={!form.weekly[day].enabled}
                      value={form.weekly[day].quantity}
                      onChange={e => setDay(day, { quantity: e.target.value })}
                      className={`${INPUT} w-24 text-center disabled:opacity-50`}
                    />
                  </li>
                );
              })}
            </ul>
          </fieldset>

          <div className='flex items-start justify-between gap-md rounded-lg border border-slate-200 p-sm'>
            <div>
              <p id={field('auto-label')} className='text-sm font-semibold text-slate-900'>
                {t('automatic')}
              </p>
              <p id={field('auto-hint')} className='text-xs text-slate-600 mt-xxs'>
                {t('automaticHint')}
              </p>
            </div>
            <Switch
              checked={form.autoPublish}
              onCheckedChange={checked => set('autoPublish', checked)}
              aria-labelledby={field('auto-label')}
              aria-describedby={field('auto-hint')}
            />
          </div>

          {error && (
            <div
              role='alert'
              className='flex items-start gap-sm rounded-lg border border-red-200 bg-red-50 p-sm'
            >
              <CircleAlert className='h-4 w-4 shrink-0 text-red-600' aria-hidden='true' />
              <div>
                <p className='text-xs text-red-700'>{error.message}</p>
                <FailureReference reference={error.reference} />
              </div>
            </div>
          )}
        </form>

        <DialogFooter className='gap-sm'>
          <Button variant='outline' onClick={onClose} disabled={change.isPending}>
            {t('cancel')}
          </Button>
          <Button
            type='submit'
            form={field('form')}
            disabled={change.isPending}
            aria-busy={change.isPending}
          >
            {change.isPending ? t('saving') : t('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
