'use client';

import { useCallback, useState, type ChangeEvent, type ReactNode } from 'react';
import { ImagePlus, X } from 'lucide-react';

/** The types the offer and Surprise Bag photo routes keep (`IMAGE_PRESETS.offer`). */
export const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp';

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
export interface PhotoFieldCopy {
  label: string;
  /** Next to the label: optional, and the types. */
  hint: string;
  /** The empty drop zone's call to pick one. */
  cta: string;
  previewAlt: string;
  /** Takes back the photo just picked. */
  remove: string;
  /** Picks another in place of the stored one (`current`). */
  replace?: string;
}

interface PhotoFieldProps {
  copy: PhotoFieldCopy;
  picked: PickedPhoto | null;
  onPick: (event: ChangeEvent<HTMLInputElement>) => void;
  onRemove: () => void;
  /** The photo already stored, shown until another is picked; it is replaced, never removed. */
  current?: string | undefined;
  disabled?: boolean;
  /** Under the field, e.g. why a photo helps. */
  children?: ReactNode;
}

const FILE_INPUT = 'sr-only';

/**
 * The offer and Surprise Bag photo field: an empty drop zone, or the preview
 * of the photo picked (removable) or stored (replaceable). Shared by the
 * one-off offer panel and the Surprise Bag form.
 */
export function PhotoField({
  copy,
  picked,
  onPick,
  onRemove,
  current,
  disabled = false,
  children,
}: PhotoFieldProps) {
  const shown = picked?.preview ?? current;
  return (
    <div className='space-y-xs'>
      <div className='flex items-center justify-between'>
        <p className='text-xs font-semibold text-slate-700'>{copy.label}</p>
        <span className='text-[11px] text-slate-400'>{copy.hint}</span>
      </div>

      {shown ? (
        <div className='relative rounded-lg overflow-hidden border border-slate-200'>
          {/* A `data:` preview or the stored offer photo, as the offer card shows it. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={shown} alt={copy.previewAlt} className='w-full h-28 object-cover' />
          {picked ? (
            <>
              <button
                type='button'
                onClick={onRemove}
                disabled={disabled}
                aria-label={copy.remove}
                className='absolute top-1.5 end-1.5 rounded-full bg-black/50 p-xs text-white hover:bg-black/70 transition-colors'
              >
                <X className='h-3 w-3' />
              </button>
              <p className='absolute bottom-0 inset-x-0 bg-black/40 px-sm py-xs text-[10px] text-white truncate'>
                {picked.file.name}
              </p>
            </>
          ) : (
            copy.replace && (
              <label className='absolute bottom-1.5 end-1.5 inline-flex cursor-pointer items-center gap-xs rounded-md bg-black/50 px-sm py-xs text-xs text-white hover:bg-black/70 transition-colors focus-within:ring-2 focus-within:ring-primary/30'>
                <ImagePlus className='h-3 w-3' aria-hidden='true' />
                {copy.replace}
                <input
                  type='file'
                  accept={PHOTO_ACCEPT}
                  className={FILE_INPUT}
                  disabled={disabled}
                  onChange={onPick}
                />
              </label>
            )
          )}
        </div>
      ) : (
        <label className='flex flex-col items-center justify-center gap-1.5 h-20 rounded-lg border-2 border-dashed border-slate-200 bg-slate-50 cursor-pointer hover:border-primary/50 hover:bg-primary/5 transition-colors focus-within:ring-2 focus-within:ring-primary/30'>
          <ImagePlus className='h-5 w-5 text-slate-400' />
          <span className='text-xs text-slate-400'>{copy.cta}</span>
          <input
            type='file'
            accept={PHOTO_ACCEPT}
            className={FILE_INPUT}
            disabled={disabled}
            onChange={onPick}
          />
        </label>
      )}
      {children}
    </div>
  );
}
