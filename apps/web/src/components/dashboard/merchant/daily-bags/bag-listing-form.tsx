'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CircleAlert } from 'lucide-react';
import { discountPercentOf } from '@foodwaste/shared';

import { FailureReference } from '@/components/failure-reference';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { useBagListingChange, useBagListingPhoto, useBagShop } from '@/hooks/use-daily-bags';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat, MISSING_VALUE } from '@/lib/use-format';
import { cn } from '@/lib/utils';
import type { BagListing, BagSuggestionListing } from '@/services/availability.service';

import {
  DESCRIPTION_LENGTH,
  NAME_LENGTH,
  WEEKDAYS,
  bodyOf,
  dynamicLevelsOf,
  formError,
  formOf,
  formOfSuggestion,
  isUniformWeek,
  sameQuantityOf,
  typedCustomerPrice,
  typedOriginalPrice,
  weekTotal,
  withDayEnabled,
  withDiscount,
  withOriginalPrice,
  withSameQuantity,
  type BagForm,
  type WeekMode,
  type Weekday,
} from './bag-listing-form-state';
import { OfferCardField, usePhotoPick } from '../photo-field';
import { OfferWindow, OfferWindowColumn, OfferWindowSection } from '../offer-window/offer-window';
import { PriceBlock } from '../offer-window/price-block';
import { QuantityStepper } from '../offer-window/quantity-stepper';
import { typedDir } from '../offer-window/typed-dir';
import { BagPhotoReminder } from './bag-photo';
import { DynamicPricingField, useDynamicRefusalCopy } from './dynamic-pricing-field';
import { MAX_DAY_QUANTITY } from './day-actions';

interface BagListingFormProps {
  establishmentId: string;
  /** The bag to change; null sets up a new one. */
  listing: BagListing | null;
  /** A new bag filled from a suggested offer (`listing` null); its categories go with it. */
  suggested?: BagSuggestionListing;
  onClose: () => void;
}

const FIELD =
  'w-full h-11 rounded-md border border-input bg-background text-md md:text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary';
const INPUT = `${FIELD} px-sm`;
const LABEL = 'block text-xs font-semibold text-slate-700';
const HINT = 'text-xs text-slate-500';
const DAY_CHIP =
  'flex h-9 min-w-0 cursor-pointer items-center justify-center rounded-md border text-xs font-semibold focus-within:ring-2 focus-within:ring-ring';
const LINK =
  'text-start text-xs font-semibold text-primary-500 underline underline-offset-2 hover:text-primary-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** What the form says went wrong; `detail` is the server's reason under the headline. */
interface FormFailure {
  message: string;
  detail?: string;
  reference: string | null;
}

/**
 * Setting up or changing one Surprise Bag, in the offer window (DESIGN.md
 * §13.19, owner concept F): the card, which is the photo field, with the name
 * and text under it; the price as an original value and a discount chip, and
 * the value promise; the week (one stepper for every selling day, or a number
 * per day) and the times, with the automatic switch (off unless the merchant
 * turns it on). New and Edit are the same window. Mounted only while open, so
 * each opening starts from the bag as stored.
 *
 * The photo is sent once the bag is saved (a new bag needs its id first). A
 * failed upload leaves the bag saved: the form stays open on it, says so with
 * the server's reason, and the next Save changes that bag and sends the photo
 * again, never setting up a second bag.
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
  const dynamicRefusalCopy = useDynamicRefusalCopy();
  const id = useId();
  const [form, setForm] = useState<BagForm>(() =>
    listing === null && suggested
      ? formOfSuggestion(suggested)
      : formOf(listing, { name: t('defaultName'), description: t('defaultDescription') }),
  );
  // A saved week with different numbers opens on them, never hidden behind one.
  const [weekMode, setWeekMode] = useState<WeekMode>(() =>
    isUniformWeek(form.weekly) ? 'same' : 'perDay',
  );
  const [error, setError] = useState<FormFailure | null>(null);
  // The bag this opening saved: a Save after a failed photo changes it.
  const [saved, setSaved] = useState<BagListing | null>(null);
  const target = saved ?? listing;
  const change = useBagListingChange(establishmentId);
  const photoUpload = useBagListingPhoto(establishmentId);
  const photo = usePhotoPick();
  // The shop the page already read: its name on the card, its photo or cover while the bag has none.
  const { shop } = useBagShop();
  const busy = change.isPending || photoUpload.isPending;

  const set = <K extends keyof BagForm>(key: K, value: BagForm[K]) =>
    setForm(current => ({ ...current, [key]: value }));
  const setWeek = (next: (weekly: BagForm['weekly']) => BagForm['weekly']) =>
    setForm(current => ({ ...current, weekly: next(current.weekly) }));
  const setDayEnabled = (day: Weekday, enabled: boolean) =>
    setWeek(weekly => withDayEnabled(weekly, day, enabled, weekMode));
  const setDayQuantity = (day: Weekday, quantity: string) =>
    setWeek(weekly => ({ ...weekly, [day]: { ...weekly[day], quantity } }));

  const title =
    target === null
      ? t('titleNew')
      : target.status === 'setup_needed'
        ? t('titleFinish')
        : t('titleEdit');
  const originalPrice = typedOriginalPrice(form);
  const customerPrice = typedCustomerPrice(form);
  const anyDaySells = WEEKDAYS.some(day => form.weekly[day].enabled);
  const dynamicLevels = dynamicLevelsOf(form);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const invalid = formError(form, target);
    if (invalid) {
      // `dynamicPricing` is said only for a refusal, so `ok` there cannot be reached.
      const message =
        invalid !== 'dynamicPricing'
          ? t(`errors.${invalid}`)
          : dynamicLevels.ok
            ? t('errors.failed')
            : dynamicRefusalCopy(dynamicLevels.reason, originalPrice, customerPrice);
      setError({ message, reference: null });
      return;
    }
    setError(null);
    const body = bodyOf(form);
    const image = photo.picked?.file;
    change.mutate(
      target === null
        ? {
            action: 'create',
            body: suggested ? { ...body, categories: suggested.categories } : body,
          }
        : { action: 'update', listingId: target.id, body },
      {
        onSuccess: bag => {
          setSaved(bag);
          if (!image) {
            onClose();
            return;
          }
          photoUpload.mutate(
            { listingId: bag.id, image },
            {
              onSuccess: onClose,
              onError: failure => {
                const copy = failureCopy(failure, t('errors.photoRetry'));
                setError({
                  message: t('errors.photoNotSaved'),
                  detail: copy.message,
                  reference: copy.reference,
                });
              },
            },
          );
        },
        onError: failure => setError(failureCopy(failure, t('errors.failed'))),
      },
    );
  };

  const field = (name: string) => `${id}-${name}`;

  const message = error && (
    <div
      role='alert'
      className='flex items-start gap-sm rounded-lg border border-red-200 bg-red-50 p-sm'
    >
      <CircleAlert className='h-4 w-4 shrink-0 text-red-600' aria-hidden='true' />
      <div className='min-w-0'>
        <p className='text-xs text-red-700'>{error.message}</p>
        {error.detail && <p className='text-xs text-red-700 mt-xxs'>{error.detail}</p>}
        <FailureReference reference={error.reference} />
      </div>
    </div>
  );

  return (
    <OfferWindow
      onClose={onClose}
      closeDisabled={busy}
      title={title}
      intro={t('intro')}
      busy={busy}
      message={message}
      actions={
        <>
          <Button variant='outline' onClick={onClose} disabled={busy}>
            {t('cancel')}
          </Button>
          <Button type='submit' form={field('form')} disabled={busy} aria-busy={busy}>
            {busy ? t('saving') : t('save')}
          </Button>
        </>
      }
    >
      <form id={field('form')} onSubmit={submit} noValidate className='contents'>
        <OfferWindowColumn>
          <OfferCardField
            copy={{
              label: t('photo'),
              hint: t('photoHint'),
              cta: t('photoCta'),
              previewAlt: t('photoPreviewAlt'),
              remove: t('photoRemove'),
              replace: t('photoReplace'),
            }}
            picked={photo.picked}
            onPick={photo.pick}
            onRemove={photo.clear}
            current={target?.image}
            shop={shop}
            name={form.name.trim() || MISSING_VALUE}
            originalPrice={originalPrice}
            customerPrice={customerPrice}
            disabled={busy}
          >
            {!photo.picked && !target?.image && (
              <BagPhotoReminder>{t('photoReminder')}</BagPhotoReminder>
            )}
          </OfferCardField>

          <div className='space-y-xs'>
            <div className='flex items-baseline justify-between gap-sm'>
              <label htmlFor={field('name')} className={LABEL}>
                {t('name')}
              </label>
              <span id={field('name-hint')} className={HINT}>
                {t('nameHint')}
              </span>
            </div>
            <input
              id={field('name')}
              dir={typedDir(form.name)}
              value={form.name}
              maxLength={NAME_LENGTH.max}
              onChange={e => set('name', e.target.value)}
              aria-describedby={field('name-hint')}
              className={INPUT}
            />
          </div>

          <div className='space-y-xs'>
            <div className='flex items-baseline justify-between gap-sm'>
              <label htmlFor={field('description')} className={LABEL}>
                {t('description')}
              </label>
              <span id={field('description-hint')} className={HINT}>
                {t('descriptionHint', { count: form.description.trim().length })}
              </span>
            </div>
            <textarea
              id={field('description')}
              dir={typedDir(form.description)}
              value={form.description}
              maxLength={DESCRIPTION_LENGTH.max}
              rows={3}
              onChange={e => set('description', e.target.value)}
              aria-describedby={field('description-hint')}
              className={`${INPUT} h-auto min-h-[80px] py-xs resize-none`}
            />
          </div>
        </OfferWindowColumn>

        <OfferWindowColumn>
          <OfferWindowSection title={t('priceTitle')}>
            <PriceBlock
              idPrefix={field('price')}
              valueLabel={t('originalPrice')}
              value={form.originalPrice}
              onValueChange={e => {
                const text = e.target.value;
                setForm(current => withOriginalPrice(current, text));
              }}
              percent={form.discountPercent}
              onPercentChange={percent => setForm(current => withDiscount(current, percent))}
              originalPrice={originalPrice}
              customerPrice={customerPrice}
              {...(originalPrice !== null && customerPrice !== null
                ? {
                    keptNote: t('storedPrice', {
                      percent: discountPercentOf(originalPrice, customerPrice),
                    }),
                  }
                : {})}
              disabled={busy}
            >
              <label className='flex items-start gap-sm rounded-md bg-slate-50 p-sm'>
                <input
                  type='checkbox'
                  checked={form.acceptPromise}
                  onChange={e => set('acceptPromise', e.target.checked)}
                  className='mt-xxs h-4 w-4 shrink-0 accent-primary'
                />
                <span className='text-xs text-slate-700'>
                  {t('valuePromise', {
                    price: originalPrice === null ? MISSING_VALUE : fmt.money(originalPrice, 'TND'),
                  })}
                </span>
              </label>
              <DynamicPricingField
                value={form.dynamicPricing}
                onChange={dynamicPricing => set('dynamicPricing', dynamicPricing)}
                levels={dynamicLevels}
                originalPrice={originalPrice}
                customerPrice={customerPrice}
                disabled={busy}
              />
            </PriceBlock>
          </OfferWindowSection>
        </OfferWindowColumn>

        <OfferWindowColumn>
          <OfferWindowSection title={t('week')}>
            {weekMode === 'same' ? (
              <>
                <div className='flex items-center justify-between gap-sm rounded-md bg-primary-50 p-xs ps-sm'>
                  <span className='text-sm font-semibold text-slate-900'>{t('sameEach')}</span>
                  <QuantityStepper
                    value={sameQuantityOf(form.weekly)}
                    onChange={quantity => setWeek(weekly => withSameQuantity(weekly, quantity))}
                    min={1}
                    max={MAX_DAY_QUANTITY}
                    label={t('sameEach')}
                    decreaseLabel={t('decreaseEach')}
                    increaseLabel={t('increaseEach')}
                    disabled={!anyDaySells}
                  />
                </div>
                {!isUniformWeek(form.weekly) && <p className={HINT}>{t('mixedHint')}</p>}
                <fieldset className='space-y-xs'>
                  <legend className={LABEL}>{t('sameDays')}</legend>
                  <div className='grid grid-cols-7 gap-xxs'>
                    {WEEKDAYS.map(day => {
                      const on = form.weekly[day].enabled;
                      return (
                        <label
                          key={day}
                          className={cn(
                            DAY_CHIP,
                            on
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-input bg-background text-slate-600',
                          )}
                        >
                          <input
                            type='checkbox'
                            checked={on}
                            onChange={e => setDayEnabled(day, e.target.checked)}
                            className='sr-only'
                          />
                          <span aria-hidden='true' className='truncate'>
                            {t(`daysShort.${day}`)}
                          </span>
                          <span className='sr-only'>{t(`days.${day}`)}</span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              </>
            ) : (
              <ul className='grid gap-x-sm gap-y-xs xl:grid-cols-2'>
                {WEEKDAYS.map(day => {
                  const dayName = t(`days.${day}`);
                  const on = form.weekly[day].enabled;
                  return (
                    <li key={day} className='flex items-center justify-between gap-xs'>
                      <label className='flex min-w-0 items-center gap-xs text-xs font-semibold text-slate-700'>
                        <input
                          type='checkbox'
                          checked={on}
                          onChange={e => setDayEnabled(day, e.target.checked)}
                          className='h-4 w-4 shrink-0 accent-primary'
                        />
                        <span aria-hidden='true' className='truncate'>
                          {t(`daysShort.${day}`)}
                        </span>
                        <span className='sr-only'>{dayName}</span>
                      </label>
                      <QuantityStepper
                        size='sm'
                        value={form.weekly[day].quantity}
                        onChange={quantity => setDayQuantity(day, quantity)}
                        min={1}
                        max={MAX_DAY_QUANTITY}
                        label={t('dayQuantity', { day: dayName })}
                        decreaseLabel={t('decreaseDay', { day: dayName })}
                        increaseLabel={t('increaseDay', { day: dayName })}
                        disabled={!on}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
            <div className='flex flex-wrap items-baseline justify-between gap-sm'>
              <button
                type='button'
                onClick={() => setWeekMode(mode => (mode === 'same' ? 'perDay' : 'same'))}
                className={LINK}
              >
                {weekMode === 'same' ? t('perDay') : t('sameLink')}
              </button>
              <span className={HINT}>{t('perWeek', { count: weekTotal(form.weekly) })}</span>
            </div>
          </OfferWindowSection>

          <OfferWindowSection title={t('timesTitle')}>
            <div className='grid grid-cols-3 gap-sm'>
              {(
                [
                  ['saleTime', 'sale'],
                  ['pickupStart', 'start'],
                  ['pickupEnd', 'end'],
                ] as const
              ).map(([key, name]) => (
                <div key={key} className='flex min-w-0 flex-col justify-end gap-xs'>
                  <label htmlFor={field(name)} className={LABEL}>
                    {t(key)}
                  </label>
                  <input
                    id={field(name)}
                    type='time'
                    value={form[key]}
                    onChange={e => set(key, e.target.value)}
                    className={`${FIELD} min-w-0 px-xs`}
                  />
                </div>
              ))}
            </div>
            <div className='flex items-start justify-between gap-md'>
              <div className='min-w-0'>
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
          </OfferWindowSection>
        </OfferWindowColumn>
      </form>
    </OfferWindow>
  );
}
