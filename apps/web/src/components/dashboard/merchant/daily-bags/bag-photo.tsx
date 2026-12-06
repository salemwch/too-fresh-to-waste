'use client';

import type { ReactNode } from 'react';
import { ImagePlus } from 'lucide-react';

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
