'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Badge } from '@foodwaste/ui';
import { Button } from '@foodwaste/ui';
import { CycleStatus } from '@foodwaste/shared';
import { CalendarDays, Target } from 'lucide-react';
import type { VotingCycleRow } from '@/types/voting';
import { AdminDataTable, type ColumnDef } from '@/components/dashboard/admin/admin-data-table';
import { formatCount, seasonProgressPercent } from '@/lib/format';
import { useFormat, MISSING_COUNT } from '@/lib/use-format';
import { AutoNextSeasonSwitch } from './AutoNextSeasonSwitch';

// ─── Status badge styles ──────────────────────────────────────────────────────

const STATUS_STYLES: Record<string, string> = {
  [CycleStatus.DRAFT]: 'bg-muted text-muted-foreground border-border',
  [CycleStatus.ACTIVE]: 'bg-primary/10 text-primary border-primary/20',
  [CycleStatus.BALLOT_OPEN]: 'bg-warning/10 text-warning border-warning/20',
  [CycleStatus.TALLYING]: 'bg-warning/10 text-warning border-warning/20',
  [CycleStatus.COMPLETED]: 'bg-success/10 text-success border-success/20',
  [CycleStatus.EXPIRED]: 'bg-destructive/10 text-destructive border-destructive/20',
  [CycleStatus.ARCHIVED]: 'bg-muted text-muted-foreground border-border',
};

// ─── Props ────────────────────────────────────────────────────────────────────

interface CycleTableProps {
  cycles: VotingCycleRow[];
  total: number;
  totalPages: number;
  page: number;
  isLoading: boolean;
  onPageChange: (page: number) => void;
  onEdit: (cycle: VotingCycleRow) => void;
  onActivate: (id: string) => void;
  onArchive: (id: string) => void;
  onDelete: (id: string) => void;
}

// ─── Component ───────────────────────────────────────────────────────────────

export function CycleTable({
  cycles,
  total,
  totalPages,
  page,
  isLoading,
  onPageChange,
  onEdit,
  onActivate,
  onArchive,
  onDelete,
}: CycleTableProps) {
  const t = useTranslations('adminVoting');
  const fmt = useFormat();
  const locale = useLocale();

  const columns: ColumnDef<VotingCycleRow>[] = [
    {
      key: 'name',
      header: t('table.name'),
      render: cycle => (
        <div>
          <p className='text-xs font-medium'>{cycle.name}</p>
          <p className='text-[10px] text-muted-foreground'>
            {t('table.cycleNumber', { number: cycle.cycleNumber })}
          </p>
        </div>
      ),
    },
    {
      key: 'status',
      header: t('table.status'),
      render: cycle => (
        <Badge className={`text-[10px] ${STATUS_STYLES[cycle.status] ?? ''}`}>
          {t(`status.${cycle.status.toLowerCase()}` as Parameters<typeof t>[0])}
        </Badge>
      ),
    },
    {
      key: 'dates',
      header: t('table.dates'),
      render: cycle => {
        // First and last day in Tunis: the stored end is the next season's
        // first midnight, not a day of this one.
        const range = fmt.seasonRange(cycle.cycleStartDate, cycle.cycleEndDate);
        return (
          <div className='flex items-center gap-1.5 text-xs text-muted-foreground'>
            <CalendarDays className='size-3 shrink-0' />
            <span>
              {range ? t('seasonRange', { start: range.start, end: range.end }) : MISSING_COUNT}
            </span>
          </div>
        );
      },
    },
    {
      key: 'autoMode',
      header: t('table.autoMode'),
      // Every status. Only the latest season that is not a draft decides, and
      // only while no season is live (the switch's hint says so).
      render: cycle => <AutoNextSeasonSwitch cycle={cycle} variant='compact' />,
    },
    {
      key: 'goal',
      header: t('table.seasonBagGoal'),
      render: cycle => {
        // An absent target is not a zero target: with no denominator there is no
        // percentage to draw, so the bar stays empty rather than claiming 0%.
        const pct = seasonProgressPercent(cycle.seasonBagProgress, cycle.seasonBagTarget);
        return (
          <div className='min-w-[120px]'>
            <div className='flex items-center gap-xs text-xs'>
              <Target className='size-3 shrink-0 text-muted-foreground' />
              <span className='tabular-nums'>
                {formatCount(locale, cycle.seasonBagProgress)} /{' '}
                {formatCount(locale, cycle.seasonBagTarget)}
              </span>
              {pct !== null && <span className='text-[10px] text-muted-foreground'>({pct}%)</span>}
            </div>
            <div className='mt-xs h-1 w-full overflow-hidden rounded-full bg-muted'>
              <div
                className='h-full rounded-full bg-primary transition-all'
                style={{ width: `${pct ?? 0}%` }}
              />
            </div>
          </div>
        );
      },
    },
    {
      key: 'prizes',
      header: t('table.prizes'),
      render: cycle => (
        <span className='text-xs text-muted-foreground'>
          {t('table.prizeCount', { count: cycle.prizes.length })}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t('table.actions'),
      render: cycle => (
        <div className='flex flex-wrap gap-1.5'>
          {cycle.status === CycleStatus.DRAFT && (
            <>
              <Button
                size='sm'
                variant='outline'
                className='px-sm text-[10px]'
                onClick={() => onEdit(cycle)}
              >
                {t('table.edit')}
              </Button>
              <Button size='sm' className='px-sm text-[10px]' onClick={() => onActivate(cycle._id)}>
                {t('table.activate')}
              </Button>
              <Button
                size='sm'
                variant='outline'
                className='px-sm text-[10px] border-destructive/40 text-destructive hover:bg-destructive/5'
                onClick={() => onDelete(cycle._id)}
              >
                {t('table.delete')}
              </Button>
            </>
          )}
          {cycle.status === CycleStatus.ACTIVE && (
            <Button
              size='sm'
              variant='outline'
              className='px-sm text-[10px]'
              onClick={() => onEdit(cycle)}
            >
              {t('table.edit')}
            </Button>
          )}
          {(cycle.status === CycleStatus.COMPLETED || cycle.status === CycleStatus.EXPIRED) && (
            <Button
              size='sm'
              variant='outline'
              className='px-sm text-[10px]'
              onClick={() => onArchive(cycle._id)}
            >
              {t('table.archive')}
            </Button>
          )}
          {cycle.status !== CycleStatus.DRAFT &&
            cycle.status !== CycleStatus.ACTIVE &&
            cycle.status !== CycleStatus.COMPLETED &&
            cycle.status !== CycleStatus.EXPIRED && (
              <span className='text-[10px] text-muted-foreground/50'>{MISSING_COUNT}</span>
            )}
        </div>
      ),
    },
  ];

  return (
    <AdminDataTable
      columns={columns}
      data={cycles}
      isLoading={isLoading}
      page={page}
      totalPages={totalPages}
      total={total}
      onPageChange={onPageChange}
      emptyTitle={t('table.empty')}
      emptyDescription={t('table.emptyDescription')}
    />
  );
}
