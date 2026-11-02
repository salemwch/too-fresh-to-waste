import { type LucideIcon, ArrowRight, History, TrendingUp, TrendingDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Skeleton } from '@foodwaste/ui';
import { Link } from '@/i18n/routing';
import { cn } from '@/lib/utils';

interface AdminStatCardProps {
  label: string;
  value: string | number;
  icon: LucideIcon;
  /** Retained for call-site compatibility; no longer painted as a filled chip. */
  iconBg?: string;
  iconColor?: string;
  change?: {
    value: number;
    direction: 'up' | 'down';
    label?: string;
  };
  /** The line under the value: what the number means, or what to do about it. */
  hint?: string;
  /** Makes the whole card the way into the page where the work is done. */
  href?: string;
  /** Draws the eye to the one figure that needs action. Use sparingly. */
  highlight?: boolean;
  /** A calm value: a queue at zero is good news, not a headline. */
  muted?: boolean;
  loading?: boolean;
  /**
   * The value is the last one that loaded and the refresh after it failed:
   * pass the query's `isRefetchError`. TanStack Query keeps `data` when a
   * refetch fails, so without this the card shows an old figure as current.
   */
  stale?: boolean;
}

const CARD = 'border-border bg-card flex flex-col gap-sm rounded-lg border p-md transition-colors';
const HIGHLIGHT = 'border-primary-500/30 bg-primary-500/[0.04]';
const LINK =
  'group outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

/**
 * The one statistic card of the admin area: the dashboard's "Needs your
 * attention" tiles, every `AdminKpiRow`, and each page's own figures.
 *
 * ```
 *   [ label ................ icon ]
 *   [ value                       ]
 *   [ hint or change           -> ]
 * ```
 *
 * The icon is a muted glyph, not a tinted chip: five tinted squares in a row is
 * five emphasis colours and DESIGN.md §17 allows two. Colour is kept for
 * `highlight`. `iconBg` / `iconColor` stay optional and unused so the call
 * sites that still pass them compile.
 *
 * While `loading`, the label, icon and hint are already known and stay; only
 * the value is a skeleton, the value's own height, so nothing moves when it
 * lands (DESIGN.md §15.3).
 *
 * With `stale` (and not `loading`) one more line says the figure is not up to
 * date. Muted text, not `text-warning`: warning text on the card fails AA.
 *
 * With `href` the card is a link (`@/i18n/routing`, so the locale prefix and
 * the unsaved-changes guard apply) and the hint carries an arrow.
 */
export function AdminStatCard({
  label,
  value,
  icon: Icon,
  change,
  hint,
  href,
  highlight,
  muted,
  loading,
  stale,
}: AdminStatCardProps) {
  const body = (
    <>
      <div className='flex items-center justify-between gap-sm'>
        {/* Wraps rather than truncating: fr and ar labels run longer, and an
            ellipsis left no way to read them. */}
        <span className='text-muted-foreground min-w-0 text-sm font-medium'>{label}</span>
        <Icon
          aria-hidden='true'
          className={cn(
            'size-4 shrink-0',
            highlight ? 'text-primary-500' : 'text-muted-foreground',
          )}
        />
      </div>

      {loading ? (
        <Skeleton className='h-8 w-16' />
      ) : (
        <span
          className={cn(
            'font-mono text-3xl font-bold tabular-nums',
            muted ? 'text-muted-foreground' : 'text-foreground',
          )}
        >
          {value}
        </span>
      )}

      {change && !loading && (
        <span
          className={cn(
            'flex items-center gap-xs text-xs font-medium',
            // Semantic tokens, not raw emerald/rose - those bypass the theme.
            change.direction === 'up' ? 'text-success' : 'text-destructive',
          )}
        >
          {change.direction === 'up' ? (
            <TrendingUp aria-hidden='true' className='size-3' />
          ) : (
            <TrendingDown aria-hidden='true' className='size-3' />
          )}
          {change.value > 0 ? '+' : ''}
          {change.value}
          {change.label && (
            <span className='text-muted-foreground font-normal'>{change.label}</span>
          )}
        </span>
      )}

      {hint && (
        <span className='text-muted-foreground flex items-center gap-xs text-xs'>
          {hint}
          {href && (
            // Self-mirrors under RTL rather than needing a flipped icon.
            <ArrowRight
              aria-hidden='true'
              className='size-3 shrink-0 transition-transform group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5'
            />
          )}
        </span>
      )}

      {stale && !loading && <StaleLine />}
    </>
  );

  const className = cn(CARD, href && LINK, highlight && HIGHLIGHT);

  return href ? (
    <Link href={href} className={className}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

/**
 * Its own component so that only a stale card reads translations. The label
 * is `adminDashboard.stale`, a namespace the admin layout gives every page.
 */
function StaleLine() {
  const t = useTranslations('adminDashboard');
  return (
    <span className='text-muted-foreground flex items-center gap-xs text-xs'>
      <History aria-hidden='true' className='size-3 shrink-0' />
      {t('stale')}
    </span>
  );
}
