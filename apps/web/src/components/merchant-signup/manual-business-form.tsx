'use client';

import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CircleAlert, LoaderCircle, LocateFixed, MapPin, Search } from 'lucide-react';
import { Input, Label } from '@foodwaste/ui';

import { GOOGLE_MAPS_API_KEY } from '@/lib/google-maps';

import { LazyBusinessPinMap } from './lazy-business-pin-map';
import type { LatLng, ManualBusiness, ManualBusinessErrors } from './manual-business';
import { useCurrentPosition, type PositionFailure } from './use-current-position';

/** Mirrors `BusinessInfoSchema`: name 100, street (`formattedAddress`) 500, city 100. */
const MAX_LENGTH = { name: 100, street: 500, city: 100 } as const;

const FAILURE_KEY = {
  denied: 'manualLocationDenied',
  unavailable: 'manualLocationUnavailable',
  timeout: 'manualLocationTimeout',
} as const satisfies Record<PositionFailure, string>;

/** Strip HTML tag delimiters from typed text (defense-in-depth; the API also sanitizes). */
const withoutTags = (value: string) => value.replace(/[<>]/g, '');

const INPUT_CLASS =
  'h-11 rounded-xl border-input bg-secondary/50 text-md sm:h-12 md:text-base aria-[invalid=true]:border-destructive';

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className='flex items-start gap-xs text-sm text-error'>
      <CircleAlert className='mt-xxs size-4 shrink-0' aria-hidden='true' />
      <span>{message}</span>
    </p>
  );
}

/**
 * A business Google Maps does not list: name, street, city and a map pin,
 * inline on the find step. The pin is set by a click on the map, by dragging
 * it, or by "Use my current location", which is also the way when the map
 * cannot load (no key, a failed script, a refused key). The page owns the
 * values and their errors; this only shows them.
 */
export function ManualBusinessForm({
  value,
  errors,
  onChange,
  onBackToSearch,
}: {
  value: ManualBusiness;
  errors: ManualBusinessErrors;
  onChange: (patch: Partial<ManualBusiness>) => void;
  onBackToSearch: () => void;
}) {
  const t = useTranslations('merchantSignup');
  const [mapUnavailable, setMapUnavailable] = useState(GOOGLE_MAPS_API_KEY === '');
  const handlePin = useCallback((pin: LatLng) => onChange({ pin }), [onChange]);
  const handleMapUnavailable = useCallback(() => setMapUnavailable(true), []);
  const { locate, locating, failure } = useCurrentPosition(handlePin);

  const field = (
    id: 'name' | 'street' | 'city',
    label: string,
    autoComplete: string,
    placeholder: string,
  ) => {
    const inputId = `manual-business-${id}`;
    const errorId = `${inputId}-error`;
    const error = errors[id];
    return (
      <div className='space-y-xs'>
        <Label htmlFor={inputId}>{label}</Label>
        <Input
          id={inputId}
          value={value[id]}
          onChange={event => onChange({ [id]: withoutTags(event.target.value) })}
          maxLength={MAX_LENGTH[id]}
          autoComplete={autoComplete}
          placeholder={placeholder}
          {...(error ? { 'aria-invalid': true, 'aria-describedby': errorId } : {})}
          className={INPUT_CLASS}
        />
        <FieldError id={errorId} message={error} />
      </div>
    );
  };

  const pinErrorId = 'manual-business-pin-error';

  return (
    <div className='space-y-lg'>
      <div className='space-y-md'>
        {field('name', t('manualNameLabel'), 'organization', t('manualNamePlaceholder'))}
        {field('street', t('manualStreetLabel'), 'street-address', t('manualStreetPlaceholder'))}
        {field('city', t('manualCityLabel'), 'address-level2', t('manualCityPlaceholder'))}
      </div>

      <fieldset className='space-y-sm' {...(errors.pin ? { 'aria-describedby': pinErrorId } : {})}>
        <legend className='text-sm font-medium text-foreground'>{t('manualPinLabel')}</legend>
        <p className='text-sm text-muted-foreground'>
          {mapUnavailable ? t('manualMapUnavailable') : t('manualPinHint')}
        </p>

        {!mapUnavailable && (
          <LazyBusinessPinMap
            pin={value.pin}
            onPin={handlePin}
            onUnavailable={handleMapUnavailable}
            label={t('manualMapLabel')}
          />
        )}

        <button
          id='manual-business-locate'
          type='button'
          onClick={locate}
          disabled={locating}
          className='flex min-h-11 items-center gap-sm rounded-xl px-sm text-sm font-medium text-primary hover:text-primary/80 disabled:opacity-60'
        >
          {locating ? (
            <LoaderCircle className='size-4 shrink-0 animate-spin' aria-hidden='true' />
          ) : (
            <LocateFixed className='size-4 shrink-0' aria-hidden='true' />
          )}
          {locating ? t('manualLocating') : t('manualUseLocation')}
        </button>

        {failure && (
          <p role='alert' className='flex items-start gap-xs text-sm text-error'>
            <CircleAlert className='mt-xxs size-4 shrink-0' aria-hidden='true' />
            <span>{t(FAILURE_KEY[failure])}</span>
          </p>
        )}

        {value.pin && !errors.pin && (
          <p className='flex items-center gap-xs text-sm text-muted-foreground'>
            <MapPin className='size-4 shrink-0 text-primary' aria-hidden='true' />
            <span>{t('manualPinPlaced')}</span>
            <span dir='ltr' className='tabular-nums'>
              {value.pin.lat.toFixed(5)}, {value.pin.lng.toFixed(5)}
            </span>
          </p>
        )}
        <FieldError id={pinErrorId} message={errors.pin} />
      </fieldset>

      <button
        type='button'
        onClick={onBackToSearch}
        className='flex min-h-11 items-center gap-sm text-sm font-medium text-primary underline underline-offset-2 hover:text-primary/80'
      >
        <Search className='size-4 shrink-0' aria-hidden='true' />
        {t('manualBackToSearch')}
      </button>
    </div>
  );
}
