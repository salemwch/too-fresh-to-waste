'use client';

import { useState } from 'react';
import Image from 'next/image';
import { isOptimisablePhoto } from '@/lib/photo';

/**
 * The signed-in user's photo at the foot of the merchant and admin sidebars,
 * or their initials. Through `next/image` (resized, lazy, cached) when the URL
 * is one the optimiser may fetch; any other URL, or a photo that fails to
 * load, shows the initials rather than a broken image.
 */
export function SidebarUserAvatar({
  src,
  firstName,
  lastName,
}: {
  src: string | null | undefined;
  firstName: string | null | undefined;
  lastName: string | null | undefined;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const photo = src ?? null;

  if (isOptimisablePhoto(photo) && photo !== failedSrc) {
    return (
      <Image
        src={photo}
        alt={firstName ?? ''}
        width={30}
        height={30}
        className='h-[30px] w-[30px] rounded-full object-cover shrink-0'
        onError={() => setFailedSrc(photo)}
      />
    );
  }

  return (
    <div className='h-[30px] w-[30px] rounded-full bg-white/20 grid place-items-center text-[11px] font-semibold shrink-0'>
      {firstName?.[0]}
      {lastName?.[0]}
    </div>
  );
}
