import { History } from 'lucide-react';
import { useTranslations } from 'next-intl';

/**
 * "Not up to date": the line under a figure whose refresh failed. TanStack
 * Query keeps the last `data` when a refetch fails, so without it the figure
 * reads as current. Shared by the stat cards and the impact card.
 *
 * Its own component so that only a stale figure reads translations. The label
 * is `adminDashboard.stale`, a namespace the admin layout gives every page.
 * Muted text, not `text-warning`: warning text on a card fails AA.
 */
export function StaleLine() {
  const t = useTranslations('adminDashboard');
  return (
    <span className='text-muted-foreground flex items-center gap-xs text-xs'>
      <History aria-hidden='true' className='size-3 shrink-0' />
      {t('stale')}
    </span>
  );
}
