'use client';

import Image from 'next/image';
import { useState } from 'react';

import { cn } from '@/lib/utils';

import { isOptimisablePhoto } from './hero-wall';

interface HeroPhotoProps {
  photoUrl: string | null;
  /** Shown instead of the photo: the person chose not to share one, or it cannot be served. */
  initial: string;
  /** `next/image` sizes for the column this print sits in. */
  sizes: string;
  /** The first print in the hero, which is the page's largest image. */
  eager?: boolean;
  className?: string;
}

/**
 * The square in a hero print (DESIGN.md §13.15): their photo when they shared
 * one, their initial when they did not. Never an empty grey box (§5.3).
 *
 * The photo's `alt` is empty on purpose: the name is printed right under it,
 * so a screen reader would otherwise hear it twice. A photo that fails to load
 * (a revoked Google picture, a deleted upload) falls back to the initial.
 */
export function HeroPhoto({ photoUrl, initial, sizes, eager = false, className }: HeroPhotoProps) {
  // Remembers which URL failed, so a new photo for the same card is tried again.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showPhoto = isOptimisablePhoto(photoUrl) && failedUrl !== photoUrl;

  return (
    <div
      className={cn('relative aspect-square overflow-hidden rounded-xs bg-primary-100', className)}
    >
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
          className='absolute inset-0 flex items-center justify-center font-heading text-7xl font-bold text-primary-500'
        >
          {initial}
        </span>
      )}
    </div>
  );
}
