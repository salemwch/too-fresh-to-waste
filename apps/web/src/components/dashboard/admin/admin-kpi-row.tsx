'use client';

import type { LucideIcon } from 'lucide-react';
import { AdminStatCard } from './admin-stat-card';
import { AdminStatGridSkeleton } from './admin-skeletons';

export interface KpiItem {
  label: string;
  value: string;
  icon: LucideIcon;
  /**
   * No longer painted. `AdminStatCard` dropped the filled colour chip - five
   * differently-tinted squares in one row is five emphasis colours, and
   * DESIGN.md §17 allows two - so these are inert.
   *
   * Kept optional rather than deleted because a dozen call sites still pass
   * them; required, they force every *new* call site to invent a colour pair
   * the component immediately discards.
   */
  iconBg?: string;
  iconColor?: string;
  change?: {
    value: number;
    direction: 'up' | 'down';
    label: string;
  };
  highlight?: boolean;
  /** The figure's refresh failed and it shows the last value: the query's `isRefetchError`. */
  stale?: boolean;
}

interface AdminKpiRowProps {
  items: KpiItem[];
  loading?: boolean;
  columns?: 3 | 4 | 5;
  /**
   * Every figure in the row comes from one query whose refresh failed: its
   * `isRefetchError`. A row fed by several queries marks each item instead.
   */
  stale?: boolean;
}

const GRID_COLS = {
  3: 'grid-cols-1 sm:grid-cols-3',
  4: 'grid-cols-2 md:grid-cols-4',
  5: 'grid-cols-2 md:grid-cols-3 lg:grid-cols-5',
} as const;

export function AdminKpiRow({
  items,
  loading = false,
  columns = 4,
  stale = false,
}: AdminKpiRowProps) {
  if (loading) {
    return <AdminStatGridSkeleton count={items.length || columns} />;
  }

  return (
    <div className={`grid gap-md ${GRID_COLS[columns]}`}>
      {items.map(kpi => (
        <AdminStatCard
          key={kpi.label}
          label={kpi.label}
          value={kpi.value}
          icon={kpi.icon}
          {...(kpi.change ? { change: kpi.change } : {})}
          {...(kpi.highlight ? { highlight: kpi.highlight } : {})}
          {...(stale || kpi.stale ? { stale: true } : {})}
        />
      ))}
    </div>
  );
}
