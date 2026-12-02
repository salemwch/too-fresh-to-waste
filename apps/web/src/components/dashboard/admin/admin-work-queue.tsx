'use client';

import type { LucideIcon } from 'lucide-react';

import { MISSING_COUNT } from '@/lib/format';

import { AdminStatCard } from './admin-stat-card';

export interface WorkQueueItem {
  id: string;
  label: string;
  /**
   * `undefined` while loading, `null` when its request failed, otherwise the
   * count; `0` is a real, meaningful answer.
   */
  count: number | null | undefined;
  icon: LucideIcon;
  href: string;
  /** Shown under the count - what the number means, or what to do. */
  hint: string;
  /** The count's refresh failed and it shows the last one: the query's `isRefetchError`. */
  stale?: boolean;
}

interface AdminWorkQueueProps {
  items: WorkQueueItem[];
}

/** A queue's count: the number, `undefined` while it loads, `null` once its request failed. */
export function queueCount<T>(
  data: T | undefined,
  isError: boolean,
  pick: (data: T) => number,
): number | null | undefined {
  if (data !== undefined) {
    return pick(data);
  }
  return isError ? null : undefined;
}

/** What a tile says under its count: nothing waiting, could not load, or what to do. */
export function queueHint(
  count: number | null | undefined,
  label: string,
  words: { nothing: string; unavailable: string },
): string {
  if (count === 0) return words.nothing;
  if (count === null) return words.unavailable;
  return label;
}

/**
 * The queues an admin works through, as entry points rather than statistics.
 *
 * ## The distinction from a KPI tile
 *
 * A KPI answers "how are we doing". A queue answers "what is waiting for me".
 * They share one card (`AdminStatCard`) and behave differently: a queue count
 * of zero is *good news* and renders muted with a "nothing waiting" hint, while
 * a waiting queue is highlighted. Every tile is a link into the page where the
 * work is done.
 *
 * ## Loading, failed and zero are three states
 *
 * Defaulting a pending count to `0` flashes "nothing waiting" and then jumps to
 * "7 waiting". Treating every `undefined` as loading did the opposite: a field
 * the response did not carry left the tile a skeleton forever (open reports
 * read `pendingReports`, the backend sends `pending`). So the page says which
 * state each count is in, and a failed one shows `MISSING_COUNT`, not a skeleton.
 */
export function AdminWorkQueue({ items }: AdminWorkQueueProps) {
  return (
    <div className='grid grid-cols-1 gap-md sm:grid-cols-2 xl:grid-cols-4'>
      {items.map(item => {
        const pending = (item.count ?? 0) > 0;
        return (
          <AdminStatCard
            key={item.id}
            label={item.label}
            value={item.count ?? MISSING_COUNT}
            icon={item.icon}
            href={item.href}
            hint={item.hint}
            highlight={pending}
            muted={!pending}
            loading={item.count === undefined}
            {...(item.stale ? { stale: item.stale } : {})}
          />
        );
      })}
    </div>
  );
}
