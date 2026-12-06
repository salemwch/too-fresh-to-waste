'use client';

import { useState } from 'react';
import {
  establishmentTypeIcon,
  offerVisual,
  type EstablishmentType,
  type OfferVisualEstablishment,
} from '@foodwaste/shared';

import { cn } from '@/lib/utils';

/** The boxes the dashboard draws: two thumbnails under 120px (the compact cover), and the card (§13.18). */
const SIZE_CLASS = {
  /** 48px: a Surprise Bag row, a usual offer. */
  sm: 'size-12 rounded-md',
  /** 72px: the merchant offer card. */
  md: 'size-[72px] rounded-lg',
  /** The offer card's own media, as customers see it: the full cover (the offer window, §13.19). */
  card: 'w-full aspect-[4/3] rounded-md',
} as const;

export type OfferThumbnailSize = keyof typeof SIZE_CLASS;

interface OfferThumbnailProps {
  /** The offer's or the bag's own photo; none (or '') goes to the shop's. */
  photo: string | null | undefined;
  /** The offer's shop (`images`, `type`, `name`); none draws the `other` cover. */
  shop: OfferVisualEstablishment | null | undefined;
  size: OfferThumbnailSize;
  /** The photo's alt, as the site has it; the cover's name when the shop has none. */
  alt: string;
  /** Extra classes on the box (a border). */
  className?: string;
  /** Extra classes on a photo (an inactive offer's grey). */
  photoClassName?: string;
  /** The shop type in the reader's language: the full cover's label (`card` only). */
  typeLabelOf?: (type: EstablishmentType) => string;
}

/** The URLs that failed, for the pair of URLs they failed under. */
interface Failures {
  key: string;
  urls: readonly string[];
}

/**
 * An offer's or a bag's image box (DESIGN.md §13.18): its own photo, else its
 * shop's photo, else the compact automatic cover - the cream ground and the
 * shop type's line icon at half the box. The order is `offerVisual`'s, from
 * `packages/shared`, so web and mobile cannot order it apart.
 *
 * A photo that fails to load falls to the next choice; the failures are
 * forgotten when either URL changes, so a new photo is tried again. A plain
 * `img`, as before: offer photos are stored on the storage host, not every one
 * optimisable by `next/image`.
 */
export function OfferThumbnail({
  photo,
  shop,
  size,
  alt,
  className,
  photoClassName,
  typeLabelOf,
}: OfferThumbnailProps) {
  const key = `${photo ?? ''}\n${shop?.image ?? ''}\n${String(shop?.images?.[0] ?? '')}`;
  const [failures, setFailures] = useState<Failures>({ key, urls: [] });
  const failedUrls = failures.key === key ? failures.urls : [];
  const visual = offerVisual({ image: photo }, shop, failedUrls);
  const box = cn('shrink-0 overflow-hidden', SIZE_CLASS[size], className);

  if (visual.kind === 'photo') {
    const { url } = visual;
    return (
      <div className={cn(box, 'bg-slate-100')}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt={alt}
          loading='lazy'
          className={cn('h-full w-full object-cover', photoClassName)}
          onError={() => setFailures({ key, urls: [...failedUrls, url] })}
        />
      </div>
    );
  }

  // The shop's name names the picture; with none, the alt the photo had.
  const label = visual.name || alt;
  const full = size === 'card';
  return (
    <div
      data-testid='offer-cover'
      data-cover-type={visual.type}
      className={cn(
        box,
        'flex items-center justify-center bg-brand-cream',
        full && 'flex-col gap-xs p-sm text-center',
      )}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <svg
        viewBox='0 0 24 24'
        fill='none'
        stroke='currentColor'
        strokeWidth={1.8}
        strokeLinecap='round'
        strokeLinejoin='round'
        aria-hidden='true'
        focusable='false'
        className={cn('text-brand-green', full ? 'size-8 shrink-0' : 'size-1/2')}
      >
        {establishmentTypeIcon(visual.type).map(d => (
          <path key={d} d={d} />
        ))}
      </svg>
      {full && visual.name && (
        <span
          aria-hidden='true'
          className='line-clamp-2 font-heading text-md font-bold text-primary-500'
        >
          {visual.name}
        </span>
      )}
      {full && typeLabelOf && (
        <span
          aria-hidden='true'
          className='truncate font-annotation text-lg font-semibold text-brand-green rtl:font-sans rtl:text-sm'
        >
          {typeLabelOf(visual.type)}
        </span>
      )}
    </div>
  );
}
