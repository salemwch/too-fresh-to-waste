import type { ReactNode } from 'react';

/**
 * The brand name as one left-to-right run. Inside Arabic, "Too Fresh To Waste"
 * would otherwise take the paragraph's direction for its neutral spaces and
 * could be split or reordered; `<bdi>` isolates it, and `nowrap` keeps it on
 * one line. The messages mark it with `<brand>` in every locale.
 */
export function brand(chunks: ReactNode) {
  return <bdi className='whitespace-nowrap'>{chunks}</bdi>;
}
