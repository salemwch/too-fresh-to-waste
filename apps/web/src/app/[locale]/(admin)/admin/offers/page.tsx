'use client';

import { useState, useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useCurrentHour, MS_PER_HOUR } from '@/hooks/useClock';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { actionErrorToast } from '@/lib/action-error-toast';
import { toastFailure } from '@/lib/failure-toast';
import {
  useOfferStats,
  useAdminOffers,
  useLowPickupOffers,
  usePriceViolations,
  useDeletedOffers,
  useBulkOfferAction,
  useRestoreOffer,
  useOfferDetail,
  useExpiringOffers,
  useTriggerAutoFeaturing,
  useUpdateExpiredOffers,
  useReserveOfferQuantity,
  useCancelOfferReservation,
} from '@/hooks/use-admin';
import { toast } from 'sonner';
import { adminService } from '@/services/admin.service';
import { Card, CardContent } from '@foodwaste/ui';
import { OfferStatus, type BulkOfferRefusalCode } from '@foodwaste/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { AdminDataTable, type ColumnDef } from '@/components/dashboard/admin/admin-data-table';
import { AdminStatCard } from '@/components/dashboard/admin/admin-stat-card';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import {
  Tag,
  TrendingUp,
  TrendingDown,
  TriangleAlert,
  Star,
  Trash2,
  Eye,
  EyeOff,
  RotateCcw,
  Download,
  ShoppingBag,
  Percent,
  X,
  Building2,
  User,
  Calendar,
  Package,
  Clock,
  Zap,
  RefreshCw,
  BookmarkPlus,
  BookmarkMinus,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { LOW_PICKUP_THRESHOLD, PRICE_VIOLATION_MIN_DISCOUNT } from '@/lib/admin-thresholds';
import { useFormat, MISSING_VALUE } from '@/lib/use-format';
import { useOfferTypeLabel } from '@/components/dashboard/use-offer-type-label';
import {
  ADMIN_OFFER_STATUS,
  ADMIN_OFFER_STATUS_FILTER,
  adminOfferStatusView,
} from '@/components/dashboard/admin/admin-offer-status';
import type {
  AdminOfferItem,
  AdminLowPickupItem,
  AdminPriceViolationItem,
  AdminDeletedOfferItem,
  BulkOfferAction,
  BulkOfferActionResult,
  ExpiringOfferItem,
} from '@/types/admin';
import { saveFile } from '@/lib/save-file';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Frozen so an empty result never hands children a fresh array identity. */
const EMPTY_EXPIRING: readonly ExpiringOfferItem[] = Object.freeze(
  [],
) as readonly ExpiringOfferItem[];

/**
 * Why a bulk action refused an offer, as the page words it: one per code the
 * API sends (`BULK_OFFER_REFUSAL_CODES` in `@foodwaste/shared`, so a code
 * added there does not compile until it has its wording here), and `other`
 * for a code this page does not know, or an API that sends none (before
 * `failedReasons`, a reservation was its only refusal, but this page does
 * not guess).
 */
const REFUSAL_BY_CODE = {
  OFFER_HAS_RESERVATIONS: 'reserved',
  OFFER_CANNOT_TOGGLE: 'statusNotAllowed',
  OFFER_CHANGED: 'changed',
  OFFER_NOT_FOUND: 'notFound',
  BULK_ACTION_INTERRUPTED: 'interrupted',
} as const satisfies Record<BulkOfferRefusalCode, string>;

type Refusal = (typeof REFUSAL_BY_CODE)[keyof typeof REFUSAL_BY_CODE] | 'other';

/** The order the notice lists the reasons in: the ones worth retrying first. */
const REFUSAL_ORDER: readonly Refusal[] = Object.freeze([
  'interrupted',
  'reserved',
  'changed',
  'statusNotAllowed',
  'notFound',
  'other',
]);

function refusalOf(code: string | undefined): Refusal {
  return code !== undefined && Object.hasOwn(REFUSAL_BY_CODE, code)
    ? REFUSAL_BY_CODE[code as keyof typeof REFUSAL_BY_CODE]
    : 'other';
}

/** No offer refused by the last bulk action: one identity, so the table's columns stay memoised. */
const NO_REFUSED: ReadonlyMap<string, Refusal> = new Map<string, Refusal>();

/** One toast for a failed bulk request, taken down by the next one the API answers. */
const bulkError = actionErrorToast('admin-offers-bulk-error');

/**
 * One toast for a refused restore, with the API's reason (a Surprise Bag
 * offer is never restored), taken down by the next restore that goes through.
 */
const restoreError = actionErrorToast('admin-offers-restore-error');

function fmtPct(v: number) {
  return `${Math.round(v * 100)}%`;
}

function fmtDiscount(v: number) {
  return `${v}%`;
}

function pickupRateColor(rate: number) {
  if (rate >= 0.7) return 'text-success';
  if (rate >= 0.4) return 'text-warning';
  return 'text-destructive';
}

// ─── Bulk action bar ──────────────────────────────────────────────────────────

function BulkBar({
  selected,
  onAction,
  onClear,
  isPending,
  t,
}: {
  selected: string[];
  onAction: (action: BulkOfferAction) => void;
  onClear: () => void;
  isPending: boolean;
  t: ReturnType<typeof useTranslations>;
}) {
  if (selected.length === 0) return null;
  return (
    <div className='flex items-center gap-sm rounded-lg border border-primary/20 bg-primary/5 px-md py-sm flex-wrap'>
      <span className='text-xs font-semibold text-primary'>
        {t('bulk.selected', { count: selected.length })}
      </span>
      <Separator orientation='vertical' className='h-4' />
      {[
        { action: 'feature' as BulkOfferAction, icon: Star, label: t('bulk.feature') },
        { action: 'unfeature' as BulkOfferAction, icon: Star, label: t('bulk.unfeature') },
        { action: 'enable' as BulkOfferAction, icon: Eye, label: t('bulk.enable') },
        { action: 'disable' as BulkOfferAction, icon: EyeOff, label: t('bulk.disable') },
      ].map(({ action, icon: Icon, label }) => (
        <Button
          key={action}
          size='sm'
          variant='ghost'
          className='gap-xs px-sm text-xs'
          disabled={isPending}
          onClick={() => onAction(action)}
        >
          <Icon className='size-3' />
          {label}
        </Button>
      ))}
      <Button
        size='sm'
        variant='ghost'
        className='gap-xs px-sm text-xs text-destructive hover:text-destructive'
        disabled={isPending}
        onClick={() => onAction('delete')}
      >
        <Trash2 className='size-3' />
        {t('bulk.delete')}
      </Button>
      <button
        onClick={onClear}
        className='ms-auto rounded p-xs text-muted-foreground hover:text-foreground'
        aria-label={t('bulk.clearSelection')}
      >
        <X className='size-3.5' />
      </button>
    </div>
  );
}

// ─── Offers a bulk action left unchanged ──────────────────────────────────────

/**
 * Says that the last bulk action left some offers as they were, and why: one
 * line per reason, with its count (`REFUSAL_ORDER`). Each offer went through
 * the rule of its single-offer route, so the reasons are that route's
 * refusals. On the page, not only in a toast (DESIGN.md §13.10), until
 * dismissed; the offers that still exist stay selected and are marked in the
 * table with their reason.
 */
function RefusedNotice({
  refused,
  onDismiss,
  t,
}: {
  refused: ReadonlyMap<string, Refusal>;
  onDismiss: () => void;
  t: ReturnType<typeof useTranslations>;
}) {
  const counts = useMemo(() => {
    const byReason = new Map<Refusal, number>();
    for (const reason of refused.values()) {
      byReason.set(reason, (byReason.get(reason) ?? 0) + 1);
    }
    return REFUSAL_ORDER.flatMap(reason => {
      const count = byReason.get(reason);
      return count ? [{ reason, count }] : [];
    });
  }, [refused]);
  const stillThere = counts.some(({ reason }) => reason !== 'notFound');

  return (
    <div
      role='alert'
      className='mb-md flex items-start gap-sm rounded-lg border border-warning/30 bg-warning/5 px-md py-sm'
    >
      <TriangleAlert className='mt-xxs size-4 shrink-0 text-warning' aria-hidden='true' />
      <div className='min-w-0 flex-1'>
        <p className='text-sm font-semibold'>{t('bulk.refused.title', { count: refused.size })}</p>
        <ul className='mt-xxs space-y-xxs text-xs text-muted-foreground'>
          {counts.map(({ reason, count }) => (
            <li key={reason}>{t(`bulk.refused.reasons.${reason}`, { count })}</li>
          ))}
        </ul>
        {stillThere && (
          <p className='mt-xxs text-xs text-muted-foreground'>{t('bulk.refused.stillSelected')}</p>
        )}
      </div>
      <Button variant='ghost' size='sm' className='shrink-0 text-xs' onClick={onDismiss}>
        {t('bulk.refused.dismiss')}
      </Button>
    </div>
  );
}

// ─── All offers table ─────────────────────────────────────────────────────────

function AllOffersTable({
  t,
  selected,
  refused,
  onToggle,
  onToggleAll,
  onView,
}: {
  t: ReturnType<typeof useTranslations>;
  selected: string[];
  /** Offers the last bulk action left unchanged, marked in their row with the reason. */
  refused: ReadonlyMap<string, Refusal>;
  onToggle: (id: string) => void;
  onToggleAll: (ids: string[]) => void;
  onView: (id: string) => void;
}) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const { data, isLoading } = useAdminOffers({
    page,
    limit: 20,
    ...(debouncedSearch && { search: debouncedSearch }),
    ...(status && { status }),
  });

  const offers = data?.data ?? [];
  const total = data?.meta?.total ?? 0;
  const totalPages = Math.ceil(total / 20);

  const handleSearch = useCallback((v: string) => {
    setSearch(v);
    const t = setTimeout(() => {
      setDebouncedSearch(v);
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, []);

  /**
   * Column definitions for `AdminDataTable`. These were the `<td>`s of an
   * `OfferRow` component; as renderers they lose the per-cell `onClick={onView}`
   * the old markup repeated six times, because the table handles row clicks.
   *
   * Memoised - .claude/rules/performance.md rule 1.
   */
  const columns: readonly ColumnDef<AdminOfferItem>[] = useMemo(
    () => [
      {
        key: 'offer',
        header: t('columns.offer'),
        render: offer => {
          const refusal = refused.get(offer._id);
          return (
            <div className='flex items-center gap-sm'>
              {/* Gold alone is 2.38:1 on white; the primary outline carries the 3:1 a mark needs. */}
              {offer.isFeaturedManual && (
                <Star
                  role='img'
                  aria-label={t('columns.featured')}
                  className='size-3 shrink-0 fill-gold text-primary-500'
                />
              )}
              <p className='max-w-[200px] truncate text-sm font-medium'>{offer.title}</p>
              {refusal && (
                <Badge variant='outline' className='shrink-0 border-warning text-[10px]'>
                  {t(`bulk.refused.badges.${refusal}`)}
                </Badge>
              )}
            </div>
          );
        },
      },
      {
        key: 'establishment',
        header: t('columns.establishment'),
        className: 'hidden md:table-cell',
        render: offer => (
          <p className='max-w-[160px] truncate text-xs text-muted-foreground'>
            {offer.establishment?.name ?? MISSING_VALUE}
          </p>
        ),
      },
      {
        key: 'status',
        header: t('columns.status'),
        render: offer => {
          const view = adminOfferStatusView(offer.status);
          return (
            <Badge variant={view?.variant ?? 'secondary'} className='text-[10px]'>
              {/* Was {offer.status} under a `capitalize` class - the raw enum. */}
              {view ? t(view.labelKey) : MISSING_VALUE}
            </Badge>
          );
        },
      },
      {
        key: 'discount',
        header: t('columns.discount'),
        className: 'hidden text-end text-xs tabular-nums lg:table-cell',
        render: offer => fmtDiscount(offer.pricing.discountPercentage),
      },
      {
        key: 'pickupRate',
        header: t('columns.pickupRate'),
        className: 'hidden text-end lg:table-cell',
        render: offer => (
          <span
            className={cn('text-xs font-medium tabular-nums', pickupRateColor(offer.pickupRate))}
          >
            {fmtPct(offer.pickupRate)}
          </span>
        ),
      },
      {
        key: 'quantity',
        header: t('columns.quantity'),
        className: 'hidden text-end text-xs tabular-nums text-muted-foreground xl:table-cell',
        render: offer => `${offer.soldQuantity}/${offer.totalQuantity}`,
      },
    ],
    [t, refused],
  );

  return (
    <div className='space-y-md'>
      {/*
        Was a hand-built <table> with its own header, skeleton, empty state and
        pagination. It stayed hand-built because it needed row selection, which
        AdminDataTable now supports - so the three other things it was also
        re-implementing (and drifting on: the pagination read "{total} offers"
        in hardcoded English) come from the primitive.
      */}
      <AdminDataTable
        columns={columns}
        data={offers}
        isLoading={isLoading}
        page={page}
        totalPages={totalPages}
        total={total}
        onPageChange={setPage}
        searchValue={search}
        searchPlaceholder={t('filters.searchPlaceholder')}
        onSearchChange={handleSearch}
        onRowClick={offer => onView(offer._id)}
        selection={{ selectedIds: selected, onToggle, onToggleAll }}
        filterSlot={
          <Select
            value={status || '_all'}
            onValueChange={v => {
              setStatus(v === '_all' ? '' : v);
              setPage(1);
            }}
          >
            <SelectTrigger className='h-8 w-36 text-sm'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='_all'>{t('filters.allStatuses')}</SelectItem>
              {ADMIN_OFFER_STATUS_FILTER.map(s => (
                <SelectItem key={s} value={s}>
                  {/* Rendered the raw enum before, so the filter read
                      "sold_out" on a French page. */}
                  {t(ADMIN_OFFER_STATUS[s].labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
        emptyTitle={t('empty')}
        emptyDescription={t('emptyDescription')}
      />
    </div>
  );
}

// ─── Low pickup tab ───────────────────────────────────────────────────────────

function LowPickupTab({ t }: { t: ReturnType<typeof useTranslations> }) {
  const [page, setPage] = useState(1);
  const { data, isLoading } = useLowPickupOffers(LOW_PICKUP_THRESHOLD, page);
  const items = data?.data ?? [];
  const total = data?.total ?? 0;

  return (
    <div className='space-y-md'>
      {isLoading ? (
        <div className='space-y-sm'>
          {[...Array(5)].map((_, i) => (
            <Skeleton key={i} className='h-14 rounded-lg' />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className='py-6xl text-center text-sm text-muted-foreground'>{t('lowPickupEmpty')}</p>
      ) : (
        <div className='space-y-sm'>
          {items.map((item: AdminLowPickupItem) => (
            <div
              key={item._id}
              className='flex items-center gap-md rounded-lg border border-border/60 px-md py-2.5'
            >
              <TrendingDown className='size-4 shrink-0 text-destructive' />
              <div className='flex-1 min-w-0'>
                <p className='truncate text-sm font-medium'>{item.title}</p>
                <p className='text-xs text-muted-foreground'>
                  {item.establishment?.name ?? MISSING_VALUE}
                </p>
              </div>
              <div className='text-end shrink-0'>
                <p
                  className={cn('text-sm font-bold tabular-nums', pickupRateColor(item.pickupRate))}
                >
                  {fmtPct(item.pickupRate)}
                </p>
                <p className='text-[10px] text-muted-foreground'>
                  {item.soldQuantity}/{item.totalQuantity} bags
                </p>
              </div>
              <Badge variant='secondary' className='capitalize text-[10px]'>
                {item.status}
              </Badge>
            </div>
          ))}
        </div>
      )}
      {total > 20 && (
        <div className='flex items-center justify-between text-xs text-muted-foreground'>
          <span>{total} offers</span>
          <div className='flex gap-xs'>
            <Button
              size='sm'
              variant='outline'
              className='px-sm'
              disabled={page <= 1}
              onClick={() => setPage(p => p - 1)}
            >
              ←
            </Button>
            <Button
              size='sm'
              variant='outline'
              className='px-sm'
              disabled={page * 20 >= total}
              onClick={() => setPage(p => p + 1)}
            >
              →
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Price violations tab ─────────────────────────────────────────────────────

function PriceViolationsTab({ t }: { t: ReturnType<typeof useTranslations> }) {
  const [page, setPage] = useState(1);
  const { data, isLoading } = usePriceViolations(PRICE_VIOLATION_MIN_DISCOUNT, page);
  const items = data?.data ?? [];
  const total = data?.total ?? 0;

  return (
    <div className='space-y-md'>
      {isLoading ? (
        <div className='space-y-sm'>
          {[...Array(5)].map((_, i) => (
            <Skeleton key={i} className='h-14 rounded-lg' />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className='py-6xl text-center text-sm text-muted-foreground'>{t('violationsEmpty')}</p>
      ) : (
        <div className='space-y-sm'>
          {items.map((item: AdminPriceViolationItem) => (
            <div
              key={item._id}
              className='flex items-center gap-md rounded-lg border border-warning/30 bg-warning/5 px-md py-2.5'
            >
              <TriangleAlert className='size-4 shrink-0 text-warning' />
              <div className='flex-1 min-w-0'>
                <p className='truncate text-sm font-medium'>{item.title}</p>
                <p className='text-xs text-muted-foreground'>
                  {item.establishment?.name ?? MISSING_VALUE} ·{' '}
                  {item.merchant?.email ?? MISSING_VALUE}
                </p>
              </div>
              <div className='text-end shrink-0'>
                <p className='text-sm font-bold text-warning tabular-nums'>
                  {fmtDiscount(item.pricing.discountPercentage)}
                </p>
                <p className='text-[10px] text-muted-foreground'>
                  below {PRICE_VIOLATION_MIN_DISCOUNT}% min
                </p>
              </div>
              <Badge variant='secondary' className='capitalize text-[10px]'>
                {item.status}
              </Badge>
            </div>
          ))}
        </div>
      )}
      {total > 20 && (
        <div className='flex justify-end'>
          <div className='flex gap-xs'>
            <Button
              size='sm'
              variant='outline'
              className='px-sm'
              disabled={page <= 1}
              onClick={() => setPage(p => p - 1)}
            >
              ←
            </Button>
            <Button
              size='sm'
              variant='outline'
              className='px-sm'
              disabled={page * 20 >= total}
              onClick={() => setPage(p => p + 1)}
            >
              →
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Deleted tab ──────────────────────────────────────────────────────────────

function DeletedTab({ t }: { t: ReturnType<typeof useTranslations> }) {
  const fmt = useFormat();
  const failureCopy = useFailureCopy();
  const [page, setPage] = useState(1);
  const { data, isLoading } = useDeletedOffers(page);
  const restoreMutation = useRestoreOffer();
  const items = data?.data ?? [];
  const total = data?.total ?? 0;

  return (
    <div className='space-y-md'>
      {isLoading ? (
        <div className='space-y-sm'>
          {[...Array(5)].map((_, i) => (
            <Skeleton key={i} className='h-14 rounded-lg' />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className='py-6xl text-center text-sm text-muted-foreground'>{t('deletedEmpty')}</p>
      ) : (
        <div className='space-y-sm'>
          {items.map((item: AdminDeletedOfferItem) => (
            <div
              key={item._id}
              className='flex items-center gap-md rounded-lg border border-border/60 px-md py-2.5 opacity-70'
            >
              <Trash2 className='size-4 shrink-0 text-muted-foreground' />
              <div className='flex-1 min-w-0'>
                <p className='truncate text-sm font-medium'>{item.title}</p>
                <p className='text-xs text-muted-foreground'>
                  {item.establishment?.name ?? MISSING_VALUE} ·{' '}
                  {item.deletionReason ?? t('deletedNoReason')}
                </p>
              </div>
              <p className='text-[10px] text-muted-foreground shrink-0'>
                {fmt.date(item.deletedAt) ?? MISSING_VALUE}
              </p>
              <Button
                size='sm'
                variant='outline'
                className='gap-xs px-sm text-xs shrink-0'
                disabled={restoreMutation.isPending}
                onClick={() =>
                  restoreMutation.mutate(item._id, {
                    onSuccess: () => restoreError.clear(),
                    onError: error => {
                      const failure = failureCopy(error, t('actions.restoreFailed'));
                      restoreError.show(failure.message, failure.reference);
                    },
                  })
                }
              >
                <RotateCcw className='size-3' />
                {t('actions.restore')}
              </Button>
            </div>
          ))}
        </div>
      )}
      {total > 20 && (
        <div className='flex justify-end'>
          <div className='flex gap-xs'>
            <Button
              size='sm'
              variant='outline'
              className='px-sm'
              disabled={page <= 1}
              onClick={() => setPage(p => p - 1)}
            >
              ←
            </Button>
            <Button
              size='sm'
              variant='outline'
              className='px-sm'
              disabled={page * 20 >= total}
              onClick={() => setPage(p => p + 1)}
            >
              →
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Offer detail sheet ───────────────────────────────────────────────────────

function OfferDetailSheet({ offerId, onClose }: { offerId: string | null; onClose: () => void }) {
  const fmt = useFormat();
  const t = useTranslations('dashboard.adminOffers');
  const offerTypeLabel = useOfferTypeLabel();
  const { data: offer, isLoading } = useOfferDetail(offerId);
  const statusView = offer ? adminOfferStatusView(offer.status) : null;
  const failureCopy = useFailureCopy();
  const reserveMutation = useReserveOfferQuantity();
  const cancelReservationMutation = useCancelOfferReservation();
  const [reserveQty, setReserveQty] = useState('1');
  const [cancelQty, setCancelQty] = useState('1');

  return (
    <Sheet open={!!offerId} onOpenChange={open => !open && onClose()}>
      <SheetContent className='w-full overflow-y-auto sm:max-w-lg'>
        {isLoading ? (
          <div className='space-y-lg py-2xl'>
            {[...Array(6)].map((_, i) => (
              <Skeleton key={i} className={`h-4 rounded ${i === 0 ? 'w-48' : 'w-full'}`} />
            ))}
          </div>
        ) : offer ? (
          <div className='space-y-xl py-2xl'>
            <SheetHeader>
              <div className='flex items-start gap-md'>
                <div className='flex size-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50'>
                  <Tag className='size-5 text-emerald-600' />
                </div>
                <div className='min-w-0'>
                  <SheetTitle className='text-base leading-tight'>{offer.title}</SheetTitle>
                  <div className='mt-1.5 flex flex-wrap gap-1.5'>
                    <Badge variant={statusView?.variant ?? 'secondary'} className='text-[10px]'>
                      {statusView ? t(statusView.labelKey) : MISSING_VALUE}
                    </Badge>
                    {offer.isFeaturedManual && (
                      <Badge className='border-amber-200 bg-amber-50 text-amber-700 text-[10px]'>
                        <Star className='me-xs size-2.5' />
                        {t('detail.featured')}
                      </Badge>
                    )}
                  </div>
                </div>
              </div>
            </SheetHeader>

            <Separator />

            {/* Pricing */}
            <div className='grid grid-cols-3 gap-md text-center'>
              <div className='rounded-lg bg-muted/40 px-sm py-md'>
                <p className='text-xs text-muted-foreground'>{t('detail.original')}</p>
                <p className='text-sm font-bold tabular-nums'>
                  {fmt.money(offer.pricing.originalPrice)}
                </p>
              </div>
              <div className='rounded-lg bg-emerald-50 px-sm py-md'>
                <p className='text-xs text-muted-foreground'>{t('detail.discounted')}</p>
                <p className='text-sm font-bold tabular-nums text-emerald-700'>
                  {fmt.money(offer.pricing.discountedPrice)}
                </p>
              </div>
              <div className='rounded-lg bg-violet-50 px-sm py-md'>
                <p className='text-xs text-muted-foreground'>{t('detail.discount')}</p>
                <p className='text-sm font-bold tabular-nums text-violet-700'>
                  {offer.pricing.discountPercentage}%
                </p>
              </div>
            </div>

            {/* Performance */}
            <div className='grid grid-cols-2 gap-md'>
              <div className='space-y-xxs rounded-lg border border-border/60 px-md py-2.5'>
                <p className='text-[10px] text-muted-foreground uppercase tracking-wide'>
                  {t('detail.pickupRate')}
                </p>
                <p
                  className={cn(
                    'text-lg font-bold tabular-nums',
                    pickupRateColor(offer.pickupRate),
                  )}
                >
                  {fmtPct(offer.pickupRate)}
                </p>
              </div>
              <div className='space-y-xxs rounded-lg border border-border/60 px-md py-2.5'>
                <p className='text-[10px] text-muted-foreground uppercase tracking-wide'>
                  {t('detail.bags')}
                </p>
                <p className='text-lg font-bold tabular-nums'>
                  {offer.soldQuantity}
                  <span className='text-sm font-normal text-muted-foreground'>
                    /{offer.totalQuantity}
                  </span>
                </p>
              </div>
              <div className='space-y-xxs rounded-lg border border-border/60 px-md py-2.5'>
                <p className='text-[10px] text-muted-foreground uppercase tracking-wide'>
                  {t('detail.views')}
                </p>
                <p className='text-lg font-bold tabular-nums'>{fmt.count(offer.viewCount)}</p>
              </div>
              <div className='space-y-xxs rounded-lg border border-border/60 px-md py-2.5'>
                <p className='text-[10px] text-muted-foreground uppercase tracking-wide'>
                  {t('detail.favorites')}
                </p>
                <p className='text-lg font-bold tabular-nums'>{fmt.count(offer.favoriteCount)}</p>
              </div>
            </div>

            <Separator />

            {/* Details */}
            <div className='space-y-2.5'>
              {[
                {
                  icon: Building2,
                  label: t('detail.establishment'),
                  value: offer.establishment?.name ?? MISSING_VALUE,
                },
                {
                  icon: User,
                  label: t('detail.merchant'),
                  value: offer.merchant?.email ?? MISSING_VALUE,
                },
                {
                  icon: Package,
                  label: t('detail.type'),
                  value: offerTypeLabel(offer.type) || MISSING_VALUE,
                },
                {
                  icon: Calendar,
                  label: t('detail.available'),
                  value: t('detail.availableRange', {
                    from: fmt.date(offer.availableFrom) ?? MISSING_VALUE,
                    until: fmt.date(offer.availableUntil) ?? MISSING_VALUE,
                  }),
                },
                {
                  icon: Calendar,
                  label: t('detail.created'),
                  value: fmt.date(offer.createdAt) ?? MISSING_VALUE,
                },
              ].map(({ icon: Icon, label, value }) => (
                <div key={label} className='flex items-start gap-md'>
                  <Icon className='mt-xxs size-3.5 shrink-0 text-muted-foreground' />
                  <div className='flex flex-1 items-start justify-between gap-sm text-xs'>
                    <span className='text-muted-foreground'>{label}</span>
                    <span className='text-end font-medium'>{value}</span>
                  </div>
                </div>
              ))}
            </div>

            {/* Categories */}
            {offer.categories.length > 0 && (
              <>
                <Separator />
                <div>
                  <p className='mb-sm text-[11px] font-medium uppercase tracking-wide text-muted-foreground'>
                    {t('detail.categories')}
                  </p>
                  <div className='flex flex-wrap gap-1.5'>
                    {offer.categories.map(cat => (
                      <Badge key={cat} variant='secondary' className='capitalize text-[10px]'>
                        {cat.replace(/_/g, ' ')}
                      </Badge>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* Reserve / Cancel Reservation */}
            {offer.status === OfferStatus.ACTIVE && (
              <>
                <Separator />
                <div className='space-y-md'>
                  <p className='text-[11px] font-medium uppercase tracking-wide text-muted-foreground'>
                    {t('reservation.title')}
                  </p>
                  <div className='flex items-end gap-sm'>
                    <div className='flex-1 space-y-xs'>
                      <Label className='text-xs'>{t('reservation.reserveLabel')}</Label>
                      <Input
                        type='number'
                        min={1}
                        max={offer.totalQuantity - offer.soldQuantity}
                        value={reserveQty}
                        onChange={e => setReserveQty(e.target.value)}
                        className='h-8 text-sm'
                      />
                    </div>
                    <Button
                      size='sm'
                      variant='outline'
                      className='gap-1.5 shrink-0'
                      disabled={reserveMutation.isPending || !reserveQty || Number(reserveQty) <= 0}
                      onClick={() => {
                        reserveMutation.mutate(
                          { id: offer._id, quantity: Number(reserveQty) },
                          {
                            onSuccess: () => toast.success(t('reservation.reserved')),
                            onError: error =>
                              toastFailure(failureCopy(error, t('reservation.reserveFailed'))),
                          },
                        );
                      }}
                    >
                      <BookmarkPlus className='size-3.5' />
                      {t('reservation.reserve')}
                    </Button>
                  </div>
                  <div className='flex items-end gap-sm'>
                    <div className='flex-1 space-y-xs'>
                      <Label className='text-xs'>{t('reservation.cancelLabel')}</Label>
                      <Input
                        type='number'
                        min={1}
                        value={cancelQty}
                        onChange={e => setCancelQty(e.target.value)}
                        className='h-8 text-sm'
                      />
                    </div>
                    <Button
                      size='sm'
                      variant='outline'
                      className='gap-1.5 shrink-0 text-destructive border-destructive/30'
                      disabled={
                        cancelReservationMutation.isPending || !cancelQty || Number(cancelQty) <= 0
                      }
                      onClick={() => {
                        cancelReservationMutation.mutate(
                          { id: offer._id, quantity: Number(cancelQty) },
                          {
                            onSuccess: () => toast.success(t('reservation.cancelled')),
                            // The server says why: more than are reserved, or bags
                            // customers' orders hold, with how many are free.
                            onError: error =>
                              toastFailure(failureCopy(error, t('reservation.cancelFailed'))),
                          },
                        );
                      }}
                    >
                      <BookmarkMinus className='size-3.5' />
                      {t('reservation.cancel')}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

// ─── Expiring offers tab ─────────────────────────────────────────────────────

function ExpiringTab({ t }: { t: ReturnType<typeof useTranslations> }) {
  // Hour-quantised clock, not Date.now() in render: this list shows whole hours,
  // so it re-computes on the hour instead of drifting per render.
  const currentHour = useCurrentHour();
  const { data, isLoading } = useExpiringOffers(24);
  // No `as` cast: the hook returns the array already. The cast that used to be
  // here claimed the envelope wrapper was an array, so the compiler stayed
  // quiet and the failure surfaced as `.map is not a function` in the browser.
  const items = data ?? EMPTY_EXPIRING;

  return (
    <div className='space-y-md'>
      {isLoading ? (
        <div className='space-y-sm'>
          {[...Array(5)].map((_, i) => (
            <Skeleton key={i} className='h-14 rounded-lg' />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className='py-6xl text-center text-sm text-muted-foreground'>{t('expiringEmpty')}</p>
      ) : (
        <div className='space-y-sm'>
          {items.map((item: ExpiringOfferItem) => {
            const hoursLeft = Math.max(
              0,
              Math.round((new Date(item.availableUntil).getTime() - currentHour) / MS_PER_HOUR),
            );
            return (
              <div
                key={item.id}
                className='flex items-center gap-md rounded-lg border border-warning/30 bg-warning/5 px-md py-2.5'
              >
                <Clock className='size-4 shrink-0 text-warning' />
                <div className='flex-1 min-w-0'>
                  <p className='truncate text-sm font-medium'>{item.title}</p>
                  <p className='text-xs text-muted-foreground'>
                    {item.establishment?.name ?? MISSING_VALUE}
                  </p>
                </div>
                <div className='text-end shrink-0'>
                  <p className='text-sm font-bold text-warning tabular-nums'>{hoursLeft}h left</p>
                  <p className='text-[10px] text-muted-foreground'>
                    {item.availableQuantity} bags left
                  </p>
                </div>
                <Badge variant='secondary' className='capitalize text-[10px]'>
                  {item.status}
                </Badge>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function AdminOffersPage() {
  const fmt = useFormat();
  const t = useTranslations('dashboard.adminOffers');
  const failureCopy = useFailureCopy();
  const { data: stats, isLoading: loadingStats, isRefetchError: statsStale } = useOfferStats();
  // Page 1 of each tab's list, the same query as the tab's first page: one
  // request, and its `total` is the card's count.
  const lowPickup = useLowPickupOffers(LOW_PICKUP_THRESHOLD, 1);
  const violations = usePriceViolations(PRICE_VIOLATION_MIN_DISCOUNT, 1);
  const bulkMutation = useBulkOfferAction();
  const autoFeatureMutation = useTriggerAutoFeaturing();
  const updateExpiredMutation = useUpdateExpiredOffers();

  const [selected, setSelected] = useState<string[]>([]);
  const [refused, setRefused] = useState<ReadonlyMap<string, Refusal>>(NO_REFUSED);
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [selectedOfferId, setSelectedOfferId] = useState<string | null>(null);

  const toggleSelect = useCallback((id: string) => {
    setSelected(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  }, []);

  const toggleAll = useCallback(
    (ids: string[]) => {
      const allSelected = ids.every(id => selected.includes(id));
      if (allSelected) {
        setSelected(prev => prev.filter(id => !ids.includes(id)));
      } else {
        setSelected(prev => [...new Set([...prev, ...ids])]);
      }
    },
    [selected],
  );

  /**
   * What a bulk action answered. The offers it changed leave the selection;
   * the ones it refused (`failed`, each with its reason in `failedReasons`)
   * are marked in the table and counted by reason in `RefusedNotice`, and
   * stay selected for another try, except those that no longer exist.
   */
  const settleBulk = useCallback(
    (result: BulkOfferActionResult) => {
      bulkError.clear();
      const reasons = new Map(
        result.failed.map(id => [id, refusalOf(result.failedReasons?.[id])] as const),
      );
      setSelected(result.failed.filter(id => reasons.get(id) !== 'notFound'));
      setRefused(reasons.size > 0 ? reasons : NO_REFUSED);
      if (result.processed > 0 || result.failed.length === 0) {
        toast.success(t('bulk.result.done', { count: result.processed }));
      }
    },
    [t],
  );

  // A failed request changed nothing: it says so until dismissed (DESIGN.md §13.10),
  // or until the next request is answered (`settleBulk`).
  const showBulkError = useCallback(
    (error: unknown) => {
      const { message, reference } = failureCopy(error, t('bulk.result.error'));
      bulkError.show(message, reference);
    },
    [failureCopy, t],
  );

  const handleBulkAction = (action: BulkOfferAction) => {
    if (action === 'delete') {
      setDeleteDialog(true);
      return;
    }
    bulkMutation.mutate(
      { action, offerIds: selected },
      { onSuccess: settleBulk, onError: showBulkError },
    );
  };

  const confirmDelete = () => {
    bulkMutation.mutate(
      { action: 'delete', offerIds: selected, reason: deleteReason },
      {
        onSuccess: result => {
          settleBulk(result);
          setDeleteDialog(false);
          setDeleteReason('');
        },
        onError: showBulkError,
      },
    );
  };

  const handleExport = () => {
    void adminService.exportOffers('csv').then(
      response => {
        const blob = new Blob([response.data as unknown as BlobPart], { type: 'text/csv' });
        saveFile(blob, `offers-export-${new Date().toISOString().split('T')[0]}.csv`);
      },
      (error: unknown) => toastFailure(failureCopy(error, t('actions.exportFailed'))),
    );
  };

  return (
    <div className='space-y-xl'>
      {/* Header */}
      <div className='flex items-start justify-between gap-lg'>
        <div>
          <h1 className='text-xl font-bold tracking-tight'>{t('title')}</h1>
          <p className='mt-xxs text-sm text-muted-foreground'>{t('description')}</p>
        </div>
        <div className='flex gap-sm shrink-0'>
          <Button
            variant='outline'
            size='sm'
            className='gap-1.5'
            disabled={autoFeatureMutation.isPending}
            onClick={() =>
              autoFeatureMutation.mutate(undefined, {
                onSuccess: data => {
                  const result = data as {
                    offersAutoFeatured: number;
                    offersAutoUnfeatured: number;
                  };
                  toast.success(
                    t('actions.autoFeatureSuccess', {
                      featured: result.offersAutoFeatured,
                      unfeatured: result.offersAutoUnfeatured,
                    }),
                  );
                },
                onError: error => toastFailure(failureCopy(error, t('actions.autoFeatureFailed'))),
              })
            }
          >
            <Zap className='size-3.5' />
            {t('actions.autoFeature')}
          </Button>
          <Button
            variant='outline'
            size='sm'
            className='gap-1.5'
            disabled={updateExpiredMutation.isPending}
            onClick={() =>
              updateExpiredMutation.mutate(undefined, {
                onSuccess: () => toast.success(t('actions.expiredUpdated')),
                onError: error =>
                  toastFailure(failureCopy(error, t('actions.updateExpiredFailed'))),
              })
            }
          >
            <RefreshCw className='size-3.5' />
            {t('actions.updateExpired')}
          </Button>
          <Button variant='outline' size='sm' className='gap-1.5' onClick={handleExport}>
            <Download className='size-3.5' />
            {t('actions.export')}
          </Button>
        </div>
      </div>

      {/* Stats row */}
      <div className='grid grid-cols-2 gap-md sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-7'>
        <AdminStatCard
          label={t('stats.totalActive')}
          value={stats ? fmt.count(stats.countByStatus?.['active'] ?? 0) : MISSING_VALUE}
          icon={Tag}
          loading={loadingStats}
          stale={statsStale}
        />
        <AdminStatCard
          label={t('stats.totalBagsSold')}
          value={stats ? fmt.count(stats.totalSoldBags) : MISSING_VALUE}
          icon={ShoppingBag}
          loading={loadingStats}
          stale={statsStale}
        />
        <AdminStatCard
          label={t('stats.avgDiscount')}
          value={stats ? `${stats.avgDiscountPercentage}%` : MISSING_VALUE}
          icon={Percent}
          loading={loadingStats}
          stale={statsStale}
        />
        <AdminStatCard
          label={t('stats.pickupRate')}
          value={stats ? fmtPct(stats.platformPickupRate) : MISSING_VALUE}
          icon={TrendingUp}
          loading={loadingStats}
          stale={statsStale}
        />
        <AdminStatCard
          label={t('stats.featured')}
          value={stats ? fmt.count(stats.featuredCount) : MISSING_VALUE}
          icon={Star}
          loading={loadingStats}
          stale={statsStale}
        />
        <AdminStatCard
          label={t('stats.priceViolations')}
          value={violations.data ? fmt.count(violations.data.total) : MISSING_VALUE}
          icon={TriangleAlert}
          loading={violations.isLoading}
          stale={violations.isRefetchError}
        />
        <AdminStatCard
          label={t('stats.lowPickup')}
          value={lowPickup.data ? fmt.count(lowPickup.data.total) : MISSING_VALUE}
          icon={TrendingDown}
          loading={lowPickup.isLoading}
          stale={lowPickup.isRefetchError}
        />
      </div>

      {/* Main content */}
      <Card className='border-border/60'>
        <CardContent className='p-0'>
          <Tabs defaultValue='all'>
            <div className='border-b border-border/60 px-lg pt-xs'>
              <TabsList className='h-auto gap-0 rounded-none border-none bg-transparent p-0'>
                {[
                  { value: 'all', label: t('tabs.all'), icon: null },
                  { value: 'expiring', label: t('tabs.expiring'), icon: Clock },
                  { value: 'lowPickup', label: t('tabs.lowPickup'), icon: TrendingDown },
                  { value: 'violations', label: t('tabs.violations'), icon: TriangleAlert },
                  { value: 'deleted', label: t('tabs.deleted'), icon: Trash2 },
                ].map(tab => (
                  <TabsTrigger
                    key={tab.value}
                    value={tab.value}
                    className='relative rounded-none border-none bg-transparent px-md py-2.5 text-xs font-medium text-muted-foreground shadow-none transition-colors hover:text-foreground data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:rounded-full after:bg-transparent data-[state=active]:after:bg-primary'
                  >
                    {tab.icon && <tab.icon className='me-1.5 size-3' />}
                    {tab.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <div className='p-lg'>
              {/* Bulk action bar - only on All tab */}
              <BulkBar
                selected={selected}
                onAction={handleBulkAction}
                onClear={() => setSelected([])}
                isPending={bulkMutation.isPending}
                t={t}
              />

              <TabsContent value='all' className='mt-md'>
                {refused.size > 0 && (
                  <RefusedNotice refused={refused} onDismiss={() => setRefused(NO_REFUSED)} t={t} />
                )}
                <AllOffersTable
                  t={t}
                  selected={selected}
                  refused={refused}
                  onToggle={toggleSelect}
                  onToggleAll={toggleAll}
                  onView={setSelectedOfferId}
                />
              </TabsContent>

              <TabsContent value='expiring' className='mt-md'>
                <ExpiringTab t={t} />
              </TabsContent>

              <TabsContent value='lowPickup' className='mt-md'>
                <LowPickupTab t={t} />
              </TabsContent>

              <TabsContent value='violations' className='mt-md'>
                <PriceViolationsTab t={t} />
              </TabsContent>

              <TabsContent value='deleted' className='mt-md'>
                <DeletedTab t={t} />
              </TabsContent>
            </div>
          </Tabs>
        </CardContent>
      </Card>

      {/* Offer detail sheet */}
      <OfferDetailSheet offerId={selectedOfferId} onClose={() => setSelectedOfferId(null)} />

      {/* Delete reason dialog */}
      <Dialog open={deleteDialog} onOpenChange={setDeleteDialog}>
        <DialogContent className='max-w-md'>
          <DialogHeader>
            <DialogTitle>{t('bulk.delete')}</DialogTitle>
          </DialogHeader>
          <div className='space-y-md py-sm'>
            <p className='text-sm text-muted-foreground'>
              {t.rich('bulk.deleteDialog.body', {
                count: selected.length,
                strong: chunks => <strong>{chunks}</strong>,
              })}
            </p>
            <div className='space-y-1.5'>
              <Label htmlFor='delete-reason'>{t('bulk.deleteReason')} *</Label>
              <Textarea
                id='delete-reason'
                value={deleteReason}
                onChange={e => setDeleteReason(e.target.value)}
                placeholder={t('bulk.deleteReasonPlaceholder')}
                rows={3}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant='outline' onClick={() => setDeleteDialog(false)}>
              {t('bulk.deleteDialog.cancel')}
            </Button>
            <Button
              variant='destructive'
              disabled={!deleteReason.trim() || bulkMutation.isPending}
              onClick={confirmDelete}
            >
              {bulkMutation.isPending
                ? t('bulk.deleteDialog.deleting')
                : t('bulk.deleteDialog.confirm', { count: selected.length })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
