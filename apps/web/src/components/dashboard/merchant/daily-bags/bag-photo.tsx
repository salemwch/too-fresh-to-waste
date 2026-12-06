'use client';

import { useState, type ReactNode } from 'react';
import { ImageIcon, ImagePlus } from 'lucide-react';

interface BagPhotoProps {
  /** The bag's stored photo (`BagListingDto.image`, `DailyBagDto.image`); none shows a placeholder. */
  src: string | undefined;
  alt: string;
}

/**
 * A Surprise Bag's photo as a small square, the way the merchant offer card
 * shows an offer's (a plain `img`: offer photos are stored on the storage
 * host, not every one optimisable by `next/image`). A photo that fails to
 * load shows the same placeholder as no photo.
 */
export function BagPhoto({ src, alt }: BagPhotoProps) {
  // The URL that failed, so a new photo is tried again.
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <div className='size-12 shrink-0 overflow-hidden rounded-md border border-slate-200 bg-slate-100'>
      {src && failed !== src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={alt}
          loading='lazy'
          className='h-full w-full object-cover'
          onError={() => setFailed(src)}
        />
      ) : (
        <div
          data-testid='bag-photo-placeholder'
          className='flex h-full w-full items-center justify-center text-slate-400'
        >
          <ImageIcon className='h-5 w-5' aria-hidden='true' />
        </div>
      )}
    </div>
  );
}

/**
 * The reminder beside a bag with no photo (owner, 2026-12-06): the photo is
 * optional, and bags with one sell better.
 */
export function BagPhotoReminder({ children }: { children: ReactNode }) {
  return (
    <p className='flex items-center gap-xs text-xs text-amber-700'>
      <ImagePlus className='h-3 w-3 shrink-0' aria-hidden='true' />
      <span>{children}</span>
    </p>
  );
}
