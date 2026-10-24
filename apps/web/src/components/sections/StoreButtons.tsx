'use client';

import { useTranslations } from 'next-intl';

import { cn } from '@/lib/utils';

import type { CSSProperties } from 'react';

import { AppDownloadButton } from './AppDownloadButton';
import { STORE_GLYPHS } from './store-glyphs';

const BUTTON =
  'group flex items-center justify-center gap-sm bg-black text-white px-lg py-2.5 rounded-full hover:bg-gray-800 transition-all duration-300 shadow-md hover:shadow-lg w-full sm:w-auto outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2';

const STORES = [
  { platform: 'ios', key: 'appStore' },
  { platform: 'android', key: 'playStore' },
] as const;

interface StoreButtonsProps {
  className?: string;
  /** For a scroll reveal's `--sr-delay`. */
  style?: CSSProperties;
}

/**
 * "Download on the App Store" and "Get it on Google Play", side by side from
 * `sm`, stacked full width below it. Each opens its own store, or the launch
 * modal while that store has no listing yet (AppDownloadButton).
 *
 * The accessible name is the button's own translated words, so a screen
 * reader hears the same thing in French and Arabic as a sighted reader sees;
 * the copies this replaced announced English in every locale.
 */
export function StoreButtons({ className, style }: StoreButtonsProps) {
  const t = useTranslations('section2.downloadButtons');

  return (
    <div
      className={cn('flex flex-col sm:flex-row gap-md justify-center items-center', className)}
      style={style}
    >
      {STORES.map(({ platform, key }) => {
        const prefix = t(`${key}.prefix`);
        const name = t(`${key}.name`);
        return (
          <AppDownloadButton
            key={platform}
            platform={platform}
            className={BUTTON}
            aria-label={`${prefix} ${name}`}
          >
            <svg
              className='w-6 h-6 flex-shrink-0'
              viewBox='0 0 24 24'
              fill='currentColor'
              aria-hidden='true'
              focusable='false'
            >
              <path d={STORE_GLYPHS[platform]} />
            </svg>
            <span className='flex flex-col items-start justify-center'>
              <span className='text-xs leading-tight'>{prefix}</span>
              <span className='text-base font-semibold leading-tight'>{name}</span>
            </span>
          </AppDownloadButton>
        );
      })}
    </div>
  );
}
