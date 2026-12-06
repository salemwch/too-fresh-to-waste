'use client';

import { useCallback, useState, type ChangeEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ImagePlus, X } from 'lucide-react';
import type { OfferVisualEstablishment } from '@foodwaste/shared';

import { OfferThumbnail } from '@/components/photo/OfferThumbnail';
import { MISSING_VALUE, useFormat } from '@/lib/use-format';

import { typedDir } from './offer-window/typed-dir';

/** The types the offer and Surprise Bag photo routes keep (`IMAGE_PRESETS.offer`). */
const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp';

const FILE_INPUT = 'sr-only';

/** A photo the merchant picked, not sent yet, and its preview. */
export interface PickedPhoto {
  readonly file: File;
  /** A `data:` URL of the file, for the preview. */
  readonly preview: string;
}

/**
 * The photo a form is about to send: pick, replace, clear. The size limit is
 * the server's (`SUPABASE_MAX_FILE_SIZE_MB`, set per deployment), which names
 * it in its FILE_TOO_LARGE refusal, so nothing here guesses it.
 */
export function usePhotoPick() {
  const [picked, setPicked] = useState<PickedPhoto | null>(null);
  const pick = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset the input so the same file can be picked again after a removal.
    event.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = loaded => {
      const preview = loaded.target?.result;
      if (typeof preview === 'string') setPicked({ file, preview });
    };
    reader.readAsDataURL(file);
  }, []);
  const clear = useCallback(() => setPicked(null), []);
  return { picked, pick, clear };
}

/** What the field says, in the form's own words. */
interface PhotoFieldCopy {
  label: string;
  /** Next to the label: optional, and the types. */
  hint: string;
  /** The call to pick one, on the picture while the offer has no photo of its own. */
  cta: string;
  previewAlt: string;
  /** Takes back the photo just picked. */
  remove: string;
  /** The call to pick another, on the picture once the offer has its own photo. */
  replace?: string;
}

interface OfferCardFieldProps {
  copy: PhotoFieldCopy;
  picked: PickedPhoto | null;
  onPick: (event: ChangeEvent<HTMLInputElement>) => void;
  onRemove: () => void;
  /** The photo already stored, shown until another is picked; it is replaced, never removed. */
  current?: string | undefined;
  /** The offer's shop: its name on the card, its photo or cover when the offer has none. */
  shop: OfferVisualEstablishment | null | undefined;
  /** The offer's name as the customer reads it. */
  name: string;
  originalPrice: number | null;
  customerPrice: number | null;
  disabled?: boolean;
  /** Under the card, e.g. why a photo helps. */
  children?: ReactNode;
}

/**
 * The offer card as customers see it, and the photo field in one (DESIGN.md
 * §13.19): its picture is the offer's photo (picked or stored), else the
 * shop's, else the automatic cover (§13.18); tapping it picks a photo. A photo
 * just picked can be taken back; a stored one is replaced, never removed.
 * Shared by the one-off offer and the Surprise Bag forms.
 */
export function OfferCardField({
  copy,
  picked,
  onPick,
  onRemove,
  current,
  shop,
  name,
  originalPrice,
  customerPrice,
  disabled = false,
  children,
}: OfferCardFieldProps) {
  const tType = useTranslations('dashboard.adminShared.establishmentTypes');
  const fmt = useFormat();
  const ownPhoto = picked?.preview ?? current;
  const money = (value: number | null) =>
    value === null ? MISSING_VALUE : fmt.money(value, 'TND');

  return (
    <div className='space-y-xs'>
      <div className='rounded-lg border border-slate-200 bg-background p-xs shadow-sm'>
        <div className='relative'>
          <OfferThumbnail
            photo={ownPhoto}
            shop={shop}
            size='card'
            alt={copy.previewAlt}
            typeLabelOf={type => tType(type)}
          />
          <label
            className={`absolute inset-0 flex items-end justify-center rounded-md pb-sm focus-within:ring-2 focus-within:ring-ring ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
          >
            <span className='inline-flex items-center gap-xs rounded-full bg-background px-md py-xs text-xs font-semibold text-primary-500 shadow-sm'>
              <ImagePlus className='size-4' aria-hidden='true' />
              {ownPhoto ? (copy.replace ?? copy.cta) : copy.cta}
            </span>
            <span className='sr-only'>{copy.label}</span>
            <span className='sr-only'>{copy.hint}</span>
            <input
              type='file'
              accept={PHOTO_ACCEPT}
              className={FILE_INPUT}
              disabled={disabled}
              onChange={onPick}
            />
          </label>
          {picked && (
            <button
              type='button'
              onClick={onRemove}
              disabled={disabled}
              aria-label={copy.remove}
              className='absolute end-xs top-xs rounded-full bg-black/50 p-xs text-white transition-colors hover:bg-black/70'
            >
              <X className='size-4' aria-hidden='true' />
            </button>
          )}
        </div>
        <div className='space-y-xxs px-xs pb-xxs pt-xs'>
          <p
            dir={typedDir(name)}
            className='truncate font-heading text-md font-bold text-primary-500'
          >
            {name}
          </p>
          <div className='flex items-baseline justify-between gap-sm'>
            <p dir={typedDir(shop?.name)} className='min-w-0 truncate text-xs text-slate-500'>
              {shop?.name}
            </p>
            <p className='flex shrink-0 items-baseline gap-x-xs tabular-nums'>
              <span className='text-xs text-slate-400 line-through'>{money(originalPrice)}</span>
              <span className='text-sm font-bold text-brand-green'>{money(customerPrice)}</span>
            </p>
          </div>
        </div>
      </div>
      {picked && <p className='truncate text-xs text-slate-500'>{picked.file.name}</p>}
      {children}
    </div>
  );
}
