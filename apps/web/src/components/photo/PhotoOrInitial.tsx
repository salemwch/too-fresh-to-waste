'use client';

import Image from 'next/image';
import { useState } from 'react';

import { isOptimisablePhoto } from '@/lib/photo';
import { cn } from '@/lib/utils';

interface PhotoOrInitialProps {
  photoUrl: string | null;
  /** Shown instead of the photo: none was shared, or it cannot be served. */
  initial: string;
  /** `next/image` sizes for the box this photo sits in. */
  sizes: string;
  /** Above the fold: fetched at once rather than lazily. */
  eager?: boolean;
  /** The box: its size, shape and radius. */
  className?: string;
  /** The initial's type size, to suit the box. */
  initialClassName?: string;
}

/**
 * A photo in a box, or the initial when there is none (DESIGN.md §13.15, a hero
 * print; the public store page's avatar). Never an empty grey box (§5.3).
 *
 * The photo's `alt` is empty on purpose: every caller prints the name beside
 * it, so a screen reader would otherwise hear it twice. A photo that fails to
 * load (a revoked Google picture, a deleted upload) falls back to the initial,
 * and so does a URL the image optimiser may not fetch (`isOptimisablePhoto`).
 */
export function PhotoOrInitial({
  photoUrl,
  initial,
  sizes,
  eager = false,
  className,
  initialClassName,
}: PhotoOrInitialProps) {
  // Remembers which URL failed, so a new photo in the same box is tried again.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showPhoto = isOptimisablePhoto(photoUrl) && failedUrl !== photoUrl;

  return (
    <div className={cn('relative overflow-hidden bg-primary-100', className)}>
      {showPhoto ? (
        <Image
          src={photoUrl}
          onError={() => setFailedUrl(photoUrl)}
          alt=''
          fill
          sizes={sizes}
          className='object-cover'
          {...(eager ? { loading: 'eager' as const, fetchPriority: 'high' as const } : {})}
        />
      ) : (
        <span
          aria-hidden='true'
          className={cn(
            'absolute inset-0 flex items-center justify-center font-heading font-bold text-primary-500',
            initialClassName,
          )}
        >
          {initial}
        </span>
      )}
    </div>
  );
}
