import { cn } from '@/lib/utils';

import type { ReactNode } from 'react';

interface TapedPrintProps {
  /** The photo. It fills the print inside its white border. */
  children: ReactNode;
  /** Size and placement of the print, e.g. its height or aspect ratio. */
  className?: string;
}

/**
 * A photo printed with a white border, set a little crooked, and held on by
 * one strip of gold tape: the tape of the homepage step tickets (Section 4),
 * carried to images (DESIGN.md §13.16). At most one per section.
 *
 * The tilt mirrors in RTL so the print leans with the reading direction. The
 * tape is decoration, out of the accessibility tree; the photo keeps its own
 * alt text.
 */
export function TapedPrint({ children, className }: TapedPrintProps) {
  return (
    <div
      data-mark='print'
      className={cn('relative bg-white p-sm shadow-md -rotate-1 rtl:rotate-1', className)}
    >
      <div className='relative h-full w-full overflow-hidden'>{children}</div>
      <span className='hd-tape' aria-hidden='true' />
    </div>
  );
}
