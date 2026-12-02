'use client';

import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Flag, TriangleAlert } from 'lucide-react';
import { Badge, Button } from '@foodwaste/ui';

import { AdminDataTable, type ColumnDef } from '@/components/dashboard/admin/admin-data-table';
import { AdminModuleHeader } from '@/components/dashboard/admin/admin-module-header';
import { FailureReference } from '@/components/failure-reference';
import {
  driverReportHref,
  useDriverReports,
  usePrefetchDriverReport,
} from '@/hooks/use-driver-reports';
import { Link } from '@/i18n/routing';
import { formatDateTime, formatDistance, formatRelative } from '@/lib/format';
import { useFailureCopy } from '@/lib/use-failure-copy';
import type {
  DriverReportKindValue,
  DriverReportListItem,
  DriverReportQuery,
  DriverReportReviewStatusValue,
} from '@/types/admin';

/**
 * Driver reports and failed deliveries (T6 of
 * .claude/work/driver-settlement-rounds-and-reports.md). Opens on the open
 * ones: this is a queue an admin works through. A row opens the report on its
 * map.
 */

const PAGE_SIZE = 20;
const PLACEHOLDER = '-';

/** Frozen so the table never receives a fresh array identity per render. */
const NO_ROWS: readonly DriverReportListItem[] = Object.freeze([]);

type StatusFilter = DriverReportReviewStatusValue | 'ALL';
type KindFilter = DriverReportKindValue | 'ALL';

const STATUS_FILTERS: readonly StatusFilter[] = Object.freeze(['OPEN', 'REVIEWED', 'ALL']);
const KIND_FILTERS: readonly KindFilter[] = Object.freeze(['ALL', 'REPORT', 'FAILURE']);

export default function DriverReportsPage() {
  const t = useTranslations('adminDrivers.reports');
  const locale = useLocale();
  const prefetch = usePrefetchDriverReport();
  const failureCopy = useFailureCopy();

  const [status, setStatus] = useState<StatusFilter>('OPEN');
  const [kind, setKind] = useState<KindFilter>('ALL');
  const [page, setPage] = useState(1);

  const query = useMemo<DriverReportQuery>(
    () => ({
      page,
      limit: PAGE_SIZE,
      ...(status !== 'ALL' ? { reviewStatus: status } : {}),
      ...(kind !== 'ALL' ? { kind } : {}),
    }),
    [page, status, kind],
  );

  const { data, isLoading, isError, error, isPlaceholderData, refetch } = useDriverReports(query);
  const failure = isError ? failureCopy(error, t('errorBody')) : null;
  const rows = data?.rows ?? NO_ROWS;
  // While another filter or page loads, the rows on hand answer the previous
  // question: the skeleton stands in for them so they never look current.
  const showsSkeleton = isLoading || isPlaceholderData;

  const chooseStatus = useCallback((value: StatusFilter) => {
    setStatus(value);
    setPage(1);
  }, []);
  const chooseKind = useCallback((value: KindFilter) => {
    setKind(value);
    setPage(1);
  }, []);

  const columns = useMemo<ColumnDef<DriverReportListItem>[]>(
    () => [
      {
        key: 'order',
        header: t('col.order'),
        render: row => (
          <Link
            href={driverReportHref(row.id)}
            onMouseEnter={() => prefetch(row.id)}
            onFocus={() => prefetch(row.id)}
            className='inline-flex min-h-11 items-center rounded-md font-mono text-sm font-semibold text-primary-500 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
          >
            {row.orderNumber ?? t('unknown')}
          </Link>
        ),
      },
      {
        key: 'driver',
        header: t('col.driver'),
        render: row => <span className='text-sm'>{row.driverName ?? t('unknown')}</span>,
      },
      {
        key: 'store',
        header: t('col.store'),
        render: row => <span className='text-sm'>{row.storeName ?? t('unknown')}</span>,
      },
      {
        key: 'reason',
        header: t('col.reason'),
        render: row => <span className='text-sm'>{t(`reason.${row.reason}`)}</span>,
      },
      {
        key: 'kind',
        header: t('col.kind'),
        render: row => (
          <div className='flex flex-wrap gap-xs'>
            <Badge variant={row.kind === 'FAILURE' ? 'destructive' : 'outline'}>
              {t(`kind.${row.kind}`)}
            </Badge>
            {row.reviewStatus === 'REVIEWED' && (
              <Badge variant='secondary'>{t('reviewStatus.REVIEWED')}</Badge>
            )}
          </div>
        ),
      },
      {
        key: 'distance',
        header: t('col.distance'),
        className: 'text-end',
        render: row => (
          <span className='font-mono text-sm tabular-nums'>
            {formatDistance(locale, row.distanceToCustomerMeters) ?? t('noDistance')}
          </span>
        ),
      },
      {
        key: 'time',
        header: t('col.time'),
        className: 'text-end',
        render: row => (
          <time
            dateTime={row.createdAt}
            title={formatDateTime(locale, row.createdAt) ?? undefined}
            className='text-xs text-muted-foreground'
          >
            {formatRelative(locale, row.createdAt) ?? PLACEHOLDER}
          </time>
        ),
      },
    ],
    [t, locale, prefetch],
  );

  const filterSlot = (
    <div className='flex flex-wrap items-end gap-md'>
      <FilterGroup
        label={t('filter.status')}
        options={STATUS_FILTERS}
        value={status}
        onChange={chooseStatus}
        labelOf={value => (value === 'ALL' ? t('filter.all') : t(`reviewStatus.${value}`))}
      />
      <FilterGroup
        label={t('filter.kind')}
        options={KIND_FILTERS}
        value={kind}
        onChange={chooseKind}
        labelOf={value => (value === 'ALL' ? t('filter.all') : t(`kind.${value}`))}
      />
    </div>
  );

  return (
    <div className='flex flex-col gap-lg'>
      <AdminModuleHeader title={t('title')} subtitle={t('subtitle')} />

      {failure ? (
        <div
          role='alert'
          className='flex flex-col items-center justify-center gap-sm rounded-lg border border-border py-4xl text-center'
        >
          <TriangleAlert aria-hidden='true' className='size-12 text-muted-foreground' />
          <h2 className='text-md font-semibold'>{t('errorTitle')}</h2>
          <p className='max-w-xs text-sm text-muted-foreground'>{failure.message}</p>
          <FailureReference reference={failure.reference} />
          <Button type='button' variant='outline' onClick={() => void refetch()}>
            {t('retry')}
          </Button>
        </div>
      ) : (
        <AdminDataTable
          columns={columns}
          data={rows}
          isLoading={showsSkeleton}
          page={page}
          totalPages={data?.totalPages ?? 1}
          total={data?.total ?? 0}
          onPageChange={setPage}
          filterSlot={filterSlot}
          emptyIcon={Flag}
          emptyTitle={t('emptyTitle')}
          emptyDescription={t('emptyBody')}
        />
      )}
    </div>
  );
}

function FilterGroup<T extends string>({
  label,
  options,
  value,
  onChange,
  labelOf,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  labelOf: (value: T) => string;
}) {
  return (
    <div role='group' aria-label={label} className='flex flex-col gap-xxs'>
      <span className='text-xs text-muted-foreground'>{label}</span>
      <div className='flex flex-wrap gap-xs'>
        {options.map(option => (
          <Button
            key={option}
            type='button'
            size='sm'
            variant={value === option ? 'default' : 'outline'}
            aria-pressed={value === option}
            onClick={() => onChange(option)}
          >
            {labelOf(option)}
          </Button>
        ))}
      </div>
    </div>
  );
}
