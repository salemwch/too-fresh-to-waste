import { cn } from '@/lib/utils';

/**
 * The reference of a failed request ("Reference: ERR-..."), the smaller muted
 * line under the reason. A reader who reports the problem quotes it, and a
 * developer finds the exact failure in the API's log under that id.
 *
 * Renders nothing when no reference came (offline, a timeout, a proxy page).
 * Takes `FailureCopy.reference` from `useFailureCopy` as is.
 */
export function FailureReference({
  reference,
  className,
}: {
  reference: string | null;
  className?: string;
}) {
  if (reference === null) return null;
  return <p className={cn('text-xs text-muted-foreground', className)}>{reference}</p>;
}
