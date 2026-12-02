import { Skeleton } from '@/components/ui/skeleton';

/** The four stat cards most admin pages open with. */
const STAT_CARDS = [0, 1, 2, 3] as const;

interface AdminPageFallbackProps {
  /** Whether the page opens with its four stat cards (the reviews queue does not). */
  withStats?: boolean;
}

/**
 * An admin page's place while the client reads its URL (the `Suspense`
 * fallback every page that reads `useSearchParams` needs): its header, its
 * stat cards and its table, so nothing moves when the page arrives.
 */
export function AdminPageFallback({ withStats = true }: AdminPageFallbackProps) {
  return (
    <div className='space-y-xl'>
      <Skeleton className='h-16 rounded-lg' />
      {withStats && (
        <div className='grid grid-cols-2 md:grid-cols-4 gap-md'>
          {STAT_CARDS.map(i => (
            <Skeleton key={i} className='h-24 rounded-lg' />
          ))}
        </div>
      )}
      <Skeleton className='h-96 rounded-lg' />
    </div>
  );
}
