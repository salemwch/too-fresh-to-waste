import { AdminStatGridSkeleton } from '@/components/dashboard/admin/admin-skeletons';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * The engine tabs' loading shapes (DESIGN.md §15.3), in a module of their own:
 * the page shows them while a tab's chunk downloads, and the tab while its data
 * loads, without the page importing the tab's code.
 */

/** Rules: four cards in two columns, then the save bar. */
export function EngineRulesSkeleton() {
  return (
    <div className='space-y-xl' aria-busy='true'>
      <div className='grid grid-cols-1 gap-xl lg:grid-cols-2'>
        {[0, 1, 2, 3].map(i => (
          <Skeleton key={i} className='h-56 rounded-lg' />
        ))}
      </div>
      <Skeleton className='h-24 rounded-lg' />
    </div>
  );
}

/** Performance: the range bar, five KPIs, then the table. */
export function EnginePerformanceSkeleton() {
  return (
    <div className='space-y-xl' aria-busy='true'>
      <Skeleton className='h-10 w-64 rounded-lg' />
      <AdminStatGridSkeleton count={5} />
      <Skeleton className='h-64 rounded-lg' />
    </div>
  );
}
