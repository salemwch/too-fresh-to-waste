'use client';

import { useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  ArrowLeft,
  CircleCheck,
  FileQuestion,
  History,
  MapPinOff,
  Phone,
  Route,
  TriangleAlert,
} from 'lucide-react';
import { apiErrorCode } from '@foodwaste/shared';
import { toast } from 'sonner';
import { Badge, Button, Label, Skeleton } from '@foodwaste/ui';

import { AdminModuleHeader } from '@/components/dashboard/admin/admin-module-header';
import { DriverReportMap } from '@/components/dashboard/admin/driver-report-map';
import { FailureReference } from '@/components/failure-reference';
import { Textarea } from '@/components/ui/textarea';
import {
  driverReportHref,
  isDriverReportId,
  useDriverReport,
  useReviewDriverReport,
} from '@/hooks/use-driver-reports';
import { Link } from '@/i18n/routing';
import {
  formatDateTime,
  formatDistance,
  formatMoney,
  formatRelative,
  MISSING_COUNT,
} from '@/lib/format';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import type { DriverReport, DriverReportDetail } from '@/types/admin';

/** `DRIVER_REPORT_ADMIN_NOTE_MAX` on the backend; the API refuses a longer note. */
const ADMIN_NOTE_MAX = 1000;

/** The API's answer for an id no report has: retrying cannot find it. */
const NOT_FOUND_CODE = 'DRIVER_REPORT_NOT_FOUND';

const BACK_LINK_CLASS =
  'inline-flex min-h-11 items-center gap-xs rounded-md text-sm font-medium text-primary-500 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/**
 * Everything about one report: where the driver was, the customer's pin, the
 * store and the route on a map, the report itself, the order with its failure
 * and money, the people with call links, the other reports on the order, and
 * the "mark reviewed" action. Nothing here changes the order.
 */
export function DriverReportDetailView({ reportId }: { reportId: string }) {
  const t = useTranslations('adminDrivers.reports');
  const failureCopy = useFailureCopy();
  const { data, isLoading, isError, error, refetch } = useDriverReport(reportId);
  // A link with no id or a malformed one is never fetched; retrying cannot help.
  const badLink = !isDriverReportId(reportId);

  const back = (
    <Link href='/admin/drivers/reports' className={BACK_LINK_CLASS}>
      <ArrowLeft size={16} aria-hidden='true' className='rtl:rotate-180' />
      {t('detail.back')}
    </Link>
  );

  // The not-found page keeps its own words; the reference still goes with it.
  const failure = isError ? failureCopy(error, t('detail.errorBody')) : null;

  if (failure && apiErrorCode(error) === NOT_FOUND_CODE) {
    return (
      <div className='flex flex-col gap-lg'>
        <AdminModuleHeader title={t('title')} subtitle={t('subtitle')} actions={back} />
        <section
          aria-labelledby='report-not-found'
          className='flex flex-col items-center justify-center gap-sm rounded-lg border border-border py-4xl text-center'
        >
          <FileQuestion aria-hidden='true' className='size-12 text-muted-foreground' />
          <h2 id='report-not-found' className='text-md font-semibold'>
            {t('detail.notFoundTitle')}
          </h2>
          <p className='max-w-xs text-sm text-muted-foreground'>{t('detail.notFoundBody')}</p>
          <FailureReference reference={failure.reference} />
          <Link
            href='/admin/drivers/reports'
            className='inline-flex min-h-11 items-center rounded-md border border-border px-md text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
          >
            {t('detail.notFoundLink')}
          </Link>
        </section>
      </div>
    );
  }

  if (badLink || failure) {
    return (
      <div className='flex flex-col gap-lg'>
        <AdminModuleHeader title={t('title')} subtitle={t('subtitle')} actions={back} />
        <div
          role='alert'
          className='flex flex-col items-center justify-center gap-sm rounded-lg border border-border py-4xl text-center'
        >
          <TriangleAlert aria-hidden='true' className='size-12 text-muted-foreground' />
          <h2 className='text-md font-semibold'>{t('detail.errorTitle')}</h2>
          <p className='max-w-xs text-sm text-muted-foreground'>
            {failure ? failure.message : t('detail.badLinkBody')}
          </p>
          {failure && <FailureReference reference={failure.reference} />}
          {!badLink && (
            <Button type='button' variant='outline' onClick={() => void refetch()}>
              {t('retry')}
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (isLoading || !data) {
    return <DetailSkeleton header={back} />;
  }

  return <ReportBody detail={data} back={back} />;
}

function ReportBody({ detail, back }: { detail: DriverReportDetail; back: ReactNode }) {
  const t = useTranslations('adminDrivers.reports');
  const { report, order, customerPin, store, trail, trailTruncated, trailExpired } = detail;

  return (
    <div className='flex flex-col gap-lg'>
      <AdminModuleHeader
        title={t('detail.title', { number: order.orderNumber })}
        subtitle={`${t(`kind.${report.kind}`)} · ${t(`reason.${report.reason}`)}`}
        actions={back}
      />

      {report.position === null && (
        <p
          role='status'
          className='flex items-start gap-sm rounded-lg border border-border bg-muted/40 p-md text-sm text-foreground'
        >
          <MapPinOff aria-hidden='true' className='mt-0.5 size-4 shrink-0 text-muted-foreground' />
          {t('detail.map.noDriverPosition')}
        </p>
      )}
      {/*
        Past the retention the points are removed by a TTL that may lag: only
        an empty trail is "deleted"; one still holding points is drawn.
      */}
      {trailExpired && trail.length === 0 && (
        <MapNotice icon={<History aria-hidden='true' className={NOTICE_ICON_CLASS} />}>
          {t('detail.map.trailExpired')}
        </MapNotice>
      )}
      {trailTruncated && (
        <MapNotice icon={<Route aria-hidden='true' className={NOTICE_ICON_CLASS} />}>
          {t('detail.map.trailTruncated')}
        </MapNotice>
      )}

      <div className='grid gap-lg lg:grid-cols-[1fr_360px]'>
        <section aria-label={t('detail.map.title')} className='min-h-[420px]'>
          <DriverReportMap
            driver={report.position}
            customer={customerPin}
            store={store.position}
            trail={trail}
          />
        </section>
        <div className='flex flex-col gap-lg'>
          <ReportFacts report={report} />
          <ReviewCard report={report} />
        </div>
      </div>

      <div className='grid gap-lg md:grid-cols-2 xl:grid-cols-3'>
        <OrderCard order={detail.order} />
        <PeopleCard driver={detail.driver} customer={detail.customer} />
        <StoreCard store={store} />
      </div>

      <Timeline reports={detail.otherReports} />
    </div>
  );
}

const NOTICE_ICON_CLASS = 'mt-0.5 size-4 shrink-0 text-muted-foreground';

/** A line above the map saying why it shows less than the whole story. */
function MapNotice({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p
      role='status'
      className='flex items-start gap-sm rounded-lg border border-border bg-muted/40 p-md text-sm text-foreground'
    >
      {icon}
      {children}
    </p>
  );
}

// ── Cards ─────────────────────────────────────────────────────────────────────

function Card({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className='rounded-lg border border-border/60 bg-card p-lg'>
      <h2 id={id} className='mb-md text-sm font-semibold text-foreground'>
        {title}
      </h2>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className='flex items-baseline justify-between gap-sm py-xs'>
      <dt className='text-xs text-muted-foreground'>{label}</dt>
      <dd className='text-end text-sm text-foreground'>{children}</dd>
    </div>
  );
}

function ReportFacts({ report }: { report: DriverReport }) {
  const t = useTranslations('adminDrivers.reports');
  const tStatus = useTranslations('adminOrders.statuses');
  const locale = useLocale();
  const accuracy = formatDistance(locale, report.accuracyMeters);

  return (
    <Card id='report-facts' title={t('detail.report.heading')}>
      <dl className='divide-y divide-border'>
        <Fact label={t('detail.report.kind')}>
          <Badge variant={report.kind === 'FAILURE' ? 'destructive' : 'outline'}>
            {t(`kind.${report.kind}`)}
          </Badge>
        </Fact>
        <Fact label={t('detail.report.reason')}>{t(`reason.${report.reason}`)}</Fact>
        <Fact label={t('detail.report.note')}>
          {report.note ?? (
            <span className='text-muted-foreground'>{t('detail.report.noNote')}</span>
          )}
        </Fact>
        <Fact label={t('detail.report.statusAtReport')}>{tStatus(report.orderStatusAtReport)}</Fact>
        <Fact label={t('detail.report.distanceToCustomer')}>
          <span className='font-mono tabular-nums'>
            {formatDistance(locale, report.distanceToCustomerMeters) ??
              t('detail.report.noDistance')}
          </span>
        </Fact>
        <Fact label={t('detail.report.distanceToStore')}>
          <span className='font-mono tabular-nums'>
            {formatDistance(locale, report.distanceToStoreMeters) ?? t('detail.report.noDistance')}
          </span>
        </Fact>
        <Fact label={t('detail.report.accuracy')}>
          <span className='font-mono tabular-nums'>
            {accuracy ? `± ${accuracy}` : t('detail.report.noAccuracy')}
          </span>
        </Fact>
        <Fact label={t('detail.report.reportedAt')}>
          {formatDateTime(locale, report.createdAt) ?? MISSING_COUNT}
        </Fact>
      </dl>
    </Card>
  );
}

function ReviewCard({ report }: { report: DriverReport }) {
  const t = useTranslations('adminDrivers.reports.detail.review');
  const locale = useLocale();
  const [note, setNote] = useState('');
  const [error, setError] = useState<FailureCopy | null>(null);
  const failureCopy = useFailureCopy();
  const { mutate, isPending } = useReviewDriverReport();

  if (report.reviewStatus === 'REVIEWED') {
    return (
      <Card id='report-review' title={t('heading')}>
        <p className='flex items-center gap-xs text-sm text-foreground'>
          <CircleCheck aria-hidden='true' className='size-4 shrink-0 text-success' />
          {t('reviewedOn', { when: formatRelative(locale, report.reviewedAt) ?? MISSING_COUNT })}
        </p>
        {report.adminNote && (
          <div className='mt-sm'>
            <p className='text-xs text-muted-foreground'>{t('adminNote')}</p>
            <p className='whitespace-pre-line text-sm text-foreground'>{report.adminNote}</p>
          </div>
        )}
      </Card>
    );
  }

  const submit = () => {
    const trimmed = note.trim();
    setError(null);
    mutate(
      { reportId: report.id, ...(trimmed ? { adminNote: trimmed } : {}) },
      {
        onSuccess: () => toast.success(t('saved')),
        onError: failure => setError(failureCopy(failure, t('failed'))),
      },
    );
  };

  return (
    <Card id='report-review' title={t('heading')}>
      <div className='flex flex-col gap-xs'>
        <Label htmlFor='report-admin-note'>{t('note')}</Label>
        <Textarea
          id='report-admin-note'
          value={note}
          maxLength={ADMIN_NOTE_MAX}
          rows={3}
          onChange={e => setNote(e.target.value)}
          aria-describedby={error ? 'report-review-hint report-review-error' : 'report-review-hint'}
        />
        <p id='report-review-hint' className='text-xs text-muted-foreground'>
          {t('hint')}
        </p>
        {error && (
          <div id='report-review-error' role='alert' className='space-y-xxs'>
            <p className='text-sm text-destructive'>{error.message}</p>
            <FailureReference reference={error.reference} />
          </div>
        )}
        <Button type='button' onClick={submit} disabled={isPending} className='mt-xs'>
          {t('button')}
        </Button>
      </div>
    </Card>
  );
}

function OrderCard({ order }: { order: DriverReportDetail['order'] }) {
  const t = useTranslations('adminDrivers.reports');
  const tStatus = useTranslations('adminOrders.statuses');
  const locale = useLocale();
  const failure = order.deliveryFailure;
  const money = order.driverInstruction;

  const times = [
    ['placed', order.createdAt],
    ['assigned', order.driverAssignedAt],
    ['pickedUp', order.driverPickedUpAt],
    ['delivered', order.deliveredAt],
    ['cancelled', order.cancelledAt],
  ] as const;

  return (
    <Card id='report-order' title={t('detail.order.heading')}>
      <dl className='divide-y divide-border'>
        <Fact label={t('col.order')}>
          <span className='font-mono'>{order.orderNumber}</span>
        </Fact>
        <Fact label={t('detail.order.status')}>{tStatus(order.status)}</Fact>
        {times.map(([key, at]) =>
          at ? (
            <Fact key={key} label={t(`detail.order.${key}`)}>
              {formatDateTime(locale, at) ?? MISSING_COUNT}
            </Fact>
          ) : null,
        )}
      </dl>

      {failure && (
        <div className='mt-md rounded-md border border-destructive/30 bg-destructive/5 p-sm'>
          <h3 className='text-xs font-semibold text-destructive'>{t('detail.order.failure')}</h3>
          <dl>
            <Fact label={t('detail.order.failureReason')}>{t(`reason.${failure.reason}`)}</Fact>
            <Fact label={t('detail.order.faultParty')}>
              {t(`detail.order.fault.${failure.faultParty}`)}
            </Fact>
            <Fact label={t('detail.order.recovery')}>
              {t(`detail.order.recoveryValue.${failure.recovery}`)}
            </Fact>
            <Fact label={t('detail.order.failureNotes')}>
              {failure.notes ?? (
                <span className='text-muted-foreground'>{t('detail.order.noNotes')}</span>
              )}
            </Fact>
          </dl>
        </div>
      )}

      <h3 className='mt-md text-xs font-semibold text-foreground'>{t('detail.order.money')}</h3>
      {money ? (
        <dl>
          <Fact label={t('detail.order.payMerchant')}>
            <span className='font-mono tabular-nums'>{formatMoney(locale, money.payMerchant)}</span>
          </Fact>
          <Fact label={t('detail.order.collectFromCustomer')}>
            <span className='font-mono tabular-nums'>
              {formatMoney(locale, money.collectFromCustomer)}
            </span>
          </Fact>
          <Fact label={t('detail.order.driverKeeps')}>
            <span className='font-mono tabular-nums'>{formatMoney(locale, money.driverKeeps)}</span>
          </Fact>
        </dl>
      ) : (
        <p className='mt-xs text-sm text-muted-foreground'>{t('detail.order.noMoney')}</p>
      )}
    </Card>
  );
}

function PersonRow({
  role,
  name,
  phone,
}: {
  role: string;
  name: string | null;
  phone: string | null;
}) {
  const t = useTranslations('adminDrivers.reports.detail.people');
  const shown = name ?? t('noName');
  return (
    <div className='flex items-center justify-between gap-sm py-sm'>
      <div className='min-w-0'>
        <p className='text-xs text-muted-foreground'>{role}</p>
        <p className='truncate text-sm font-medium text-foreground'>{shown}</p>
      </div>
      {phone ? (
        <a
          href={`tel:${phone}`}
          aria-label={t('call', { name: shown })}
          className='inline-flex min-h-11 shrink-0 items-center gap-xs rounded-md border border-border px-md text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
        >
          <Phone size={16} aria-hidden='true' />
          <span dir='ltr' className='font-mono'>
            {phone}
          </span>
        </a>
      ) : (
        <span className='text-sm text-muted-foreground'>{t('noPhone')}</span>
      )}
    </div>
  );
}

function PeopleCard({
  driver,
  customer,
}: {
  driver: DriverReportDetail['driver'];
  customer: DriverReportDetail['customer'];
}) {
  const t = useTranslations('adminDrivers.reports.detail.people');
  return (
    <Card id='report-people' title={t('heading')}>
      <div className='divide-y divide-border'>
        <PersonRow role={t('driver')} name={driver.name} phone={driver.phone} />
        <PersonRow role={t('customer')} name={customer.firstName} phone={customer.phone} />
      </div>
    </Card>
  );
}

function StoreCard({ store }: { store: DriverReportDetail['store'] }) {
  const t = useTranslations('adminDrivers.reports');
  const address = store.address;
  const cityLine = address ? [address.postalCode, address.city].filter(Boolean).join(' ') : '';
  const lines = address ? [address.street, cityLine, address.country].filter(Boolean) : [];

  return (
    <Card id='report-store' title={t('detail.store.heading')}>
      <p className='text-sm font-medium text-foreground'>{store.name ?? t('unknown')}</p>
      {lines.length > 0 ? (
        <address className='mt-xs text-sm not-italic text-muted-foreground'>
          {lines.map(line => (
            <span key={line} className='block'>
              {line}
            </span>
          ))}
        </address>
      ) : (
        <p className='mt-xs text-sm text-muted-foreground'>{t('detail.store.noAddress')}</p>
      )}
    </Card>
  );
}

function Timeline({ reports }: { reports: readonly DriverReport[] }) {
  const t = useTranslations('adminDrivers.reports');
  const locale = useLocale();

  return (
    <Card id='report-timeline' title={t('detail.timeline.heading')}>
      {reports.length === 0 ? (
        <p className='text-sm text-muted-foreground'>{t('detail.timeline.empty')}</p>
      ) : (
        <ol className='flex flex-col gap-md border-s border-border ps-md'>
          {reports.map(r => (
            <li key={r.id} className='flex flex-col gap-xxs'>
              <div className='flex flex-wrap items-center gap-xs'>
                <Badge variant={r.kind === 'FAILURE' ? 'destructive' : 'outline'}>
                  {t(`kind.${r.kind}`)}
                </Badge>
                <Link
                  href={driverReportHref(r.id)}
                  className='text-sm font-medium text-primary-500 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                >
                  {t(`reason.${r.reason}`)}
                </Link>
                {r.reviewStatus === 'REVIEWED' && (
                  <Badge variant='secondary'>{t('reviewStatus.REVIEWED')}</Badge>
                )}
              </div>
              <p className='text-xs text-muted-foreground'>
                <time dateTime={r.createdAt}>{formatDateTime(locale, r.createdAt)}</time>
                {' · '}
                {formatDistance(locale, r.distanceToCustomerMeters) ?? t('noDistance')}
              </p>
              {r.note && <p className='text-sm text-foreground'>{r.note}</p>}
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

// ── Loading ───────────────────────────────────────────────────────────────────

const SKELETON_FACTS = Object.freeze([0, 1, 2, 3, 4, 5]);
const SKELETON_CARDS = Object.freeze([0, 1, 2]);

/** The page's own shape: map and facts side by side, three cards under. */
function DetailSkeleton({ header }: { header: ReactNode }) {
  const t = useTranslations('adminDrivers.reports');
  return (
    <div className='flex flex-col gap-lg' aria-busy='true'>
      <AdminModuleHeader title={t('title')} subtitle={t('subtitle')} actions={header} />
      <div className='grid gap-lg lg:grid-cols-[1fr_360px]'>
        <Skeleton className='min-h-[420px] rounded-lg' />
        <div className='flex flex-col gap-sm rounded-lg border border-border/60 bg-card p-lg'>
          {SKELETON_FACTS.map(i => (
            <Skeleton key={i} className='h-5 w-full' />
          ))}
        </div>
      </div>
      <div className='grid gap-lg md:grid-cols-2 xl:grid-cols-3'>
        {SKELETON_CARDS.map(i => (
          <Skeleton key={i} className='h-40 rounded-lg' />
        ))}
      </div>
    </div>
  );
}
