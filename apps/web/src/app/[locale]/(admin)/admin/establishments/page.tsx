'use client';

import { useState, useCallback, useRef } from 'react';
import { useTranslations } from 'next-intl';
import {
  Building2,
  ChevronDown,
  ChevronUp,
  CircleCheckBig,
  CircleX,
  Ellipsis,
  Eye,
  Star,
  CalendarClock,
  CalendarPlus,
  BadgeCheck,
  CircleAlert,
  LoaderCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  Button,
  Separator,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@foodwaste/ui';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { EstablishmentStatus, EstablishmentType } from '@foodwaste/shared';
import { AdminDataTable, type ColumnDef } from '@/components/dashboard/admin/admin-data-table';
import { StatusBadge } from '@/components/dashboard/admin/status-badge';
import {
  AdminDetailSheetSkeleton,
  AdminPendingCardsSkeleton,
} from '@/components/dashboard/admin/admin-skeletons';
import { ConfirmActionDialog } from '@/components/dashboard/admin/confirm-action-dialog';
import {
  DEFAULT_SUSPENSION_CHOICE,
  SuspensionOptions,
  effectiveOpenOrders,
  type SuspensionChoice,
} from '@/components/dashboard/admin/suspension-options';
import { ExtendTrialDialog } from '@/components/dashboard/admin/extend-trial-dialog';
import { PublishingStopPanel } from '@/components/dashboard/admin/publishing-stop-panel';
import { LocationSourceBadge } from '@/components/dashboard/admin/location-source-badge';
import { useAdminActionLabel } from '@/components/dashboard/admin/admin-action-label';
import {
  ESTABLISHMENT_TYPES,
  useEstablishmentTypeLabel,
} from '@/components/dashboard/admin/establishment-type-label';
import {
  useEstablishmentOverview,
  useEstablishmentSearch,
  useEstablishmentDetail,
  useEstablishmentStats,
  useEstablishmentActivity,
  useVerifyEstablishmentDocuments,
  usePendingApprovals,
  useApproveEstablishment,
  useUpdateEstablishmentStatus,
  useExtendEstablishmentTrial,
  useMarkEstablishmentAsPaid,
} from '@/hooks/use-admin';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import type {
  AdminEstablishment,
  EstablishmentSearchParams,
  ExtendTrialPayload,
} from '@/types/admin';
import { useFormat, MISSING_COUNT } from '@/lib/use-format';
import { actionErrorToast } from '@/lib/action-error-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { responseStatus } from '@/lib/http-failure';
import { FailureReference } from '@/components/failure-reference';

/** The colour of a last-activity date, by how long ago it was; its words are `fmt.relative`. */
function activityTone(iso: string | undefined): { dot: string; text: string } {
  if (!iso) return { dot: 'bg-muted-foreground/30', text: 'text-muted-foreground/60' };
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days < 1) return { dot: 'bg-success', text: 'text-success' };
  if (days < 7) return { dot: 'bg-emerald-400', text: 'text-foreground' };
  if (days < 30) return { dot: 'bg-amber-400', text: 'text-muted-foreground' };
  if (days < 90) return { dot: 'bg-warning', text: 'text-warning' };
  return { dot: 'bg-destructive/70', text: 'text-destructive/70' };
}

/** The one-tap extension on a trial: the length admins give most, without the dialog. */
const QUICK_TRIAL_DAYS = 30;

const trialError = actionErrorToast('admin-extend-trial-error');

/** A phone number as a `tel:` link: digits and a leading `+` only. */
function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`;
}

/** Literal keys, so the used-keys check reads each one (see `ACTION_COPY`). */
const SUBSCRIPTION_STATUS_KEY = {
  trial: 'detail.subscriptionStatus.trial',
  paid: 'detail.subscriptionStatus.paid',
  suspended: 'detail.subscriptionStatus.suspended',
} as const;

type ActionType = 'approve' | 'reject' | 'suspend' | 'reactivate';

interface ActionCopy {
  title: string;
  description: string;
  confirm: string;
  variant: 'default' | 'warning' | 'danger';
  /** `false` when the action asks for no reason (not `null`: see below). */
  reason: { label: string; placeholder: string; required: boolean } | false;
}

/**
 * The confirmation each action opens, as literal keys under
 * `dashboard.admin.establishments`. They used to be built from the action name
 * at runtime and cast, which hid them from the used-keys test: reactivate
 * shipped with no copy in any locale. Literals are checked key by key.
 *
 * The scanner compiles without lib or imports, so the map's type must stay
 * local: `satisfies Record<...>` (a lib type) would turn every key back into
 * an unchecked dynamic one. The mapped type below says the same thing. For the
 * same reason "no reason field" is `false`: without strict null checks the
 * scanner widens a `null` member to `any`, which hid the reason keys.
 */
const ACTION_COPY = {
  approve: {
    title: 'confirmApprove.title',
    description: 'confirmApprove.description',
    confirm: 'actions.approve',
    variant: 'default',
    reason: false,
  },
  reject: {
    title: 'confirmReject.title',
    description: 'confirmReject.description',
    confirm: 'actions.reject',
    variant: 'danger',
    reason: {
      label: 'confirmReject.reasonLabel',
      placeholder: 'confirmReject.reasonPlaceholder',
      required: true,
    },
  },
  suspend: {
    title: 'confirmSuspend.title',
    description: 'confirmSuspend.description',
    confirm: 'actions.suspend',
    variant: 'warning',
    reason: {
      label: 'confirmSuspend.reasonLabel',
      placeholder: 'confirmSuspend.reasonPlaceholder',
      required: false,
    },
  },
  reactivate: {
    title: 'confirmReactivate.title',
    description: 'confirmReactivate.description',
    confirm: 'actions.reactivate',
    variant: 'default',
    reason: false,
  },
} as const satisfies { [A in ActionType]: ActionCopy };

export default function AdminEstablishmentsPage() {
  const fmt = useFormat();
  const t = useTranslations('dashboard.admin.establishments');
  const tCommon = useTranslations('common');
  const failureCopy = useFailureCopy();
  const tStatus = useTranslations('common.badges.establishment');
  const typeLabel = useEstablishmentTypeLabel();
  const actionLabel = useAdminActionLabel();
  const lastActivityLabel = (iso: string | undefined): string =>
    fmt.relative(iso) ?? t('lastActivityNever');

  const [params, setParams] = useState<EstablishmentSearchParams>({ page: 1, limit: 20 });
  const [searchInput, setSearchInput] = useState('');
  const [pendingExpanded, setPendingExpanded] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionDialog, setActionDialog] = useState<{
    open: boolean;
    type: ActionType;
    establishment: AdminEstablishment;
  } | null>(null);
  const [suspension, setSuspension] = useState<SuspensionChoice>(DEFAULT_SUSPENSION_CHOICE);
  const [extendTrialOpen, setExtendTrialOpen] = useState(false);
  const [markPaidConfirmOpen, setMarkPaidConfirmOpen] = useState(false);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const { data: overview } = useEstablishmentOverview();
  const { data: pending, isLoading: loadingPending } = usePendingApprovals();
  const { data: list, isLoading: loadingList } = useEstablishmentSearch(params);
  const {
    data: detail,
    isLoading: loadingDetail,
    isError: detailFailed,
    error: detailError,
    refetch: refetchDetail,
  } = useEstablishmentDetail(selectedId);
  // Only the API saying there is no such establishment is "not found"; any other
  // failure is a failed load, with its reason, reference and Retry.
  const detailNotFound = detailFailed && responseStatus(detailError) === 404;
  const detailFailure =
    detailFailed && !detailNotFound ? failureCopy(detailError, t('detail.loadFailedBody')) : null;
  const { data: estStats, isLoading: loadingStats } = useEstablishmentStats(selectedId);
  const { data: estActivity, isLoading: loadingActivity } = useEstablishmentActivity(selectedId);
  const approveMutation = useApproveEstablishment();
  const statusMutation = useUpdateEstablishmentStatus();
  const verifyDocsMutation = useVerifyEstablishmentDocuments();
  const extendTrialMutation = useExtendEstablishmentTrial();
  const markPaidMutation = useMarkEstablishmentAsPaid();

  const handleSearchChange = useCallback((value: string) => {
    setSearchInput(value);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setParams(p => ({ ...p, page: 1, ...(value ? { search: value } : {}) }));
    }, 300);
  }, []);

  function handleStatusFilter(value: string) {
    setParams(p => {
      const { status: _s, ...rest } = p;
      return value !== 'all'
        ? { ...rest, page: 1, status: value as EstablishmentStatus }
        : { ...rest, page: 1 };
    });
  }

  function handleTypeFilter(value: string) {
    setParams(p => {
      const { type: _t, ...rest } = p;
      return value !== 'all'
        ? { ...rest, page: 1, type: value as EstablishmentType }
        : { ...rest, page: 1 };
    });
  }

  /**
   * Extends a trial, from the dialog or the one-tap button. A refusal says so
   * and stays until dismissed; it used to leave the dialog open with no word.
   */
  function extendTrial(id: string, payload: ExtendTrialPayload, onDone?: () => void) {
    extendTrialMutation.mutate(
      { id, payload },
      {
        onSuccess: () => {
          trialError.clear();
          if (payload.extendByDays !== undefined) {
            toast.success(t('detail.trialExtendedBy', { days: payload.extendByDays }));
          } else {
            toast.success(t('detail.trialExtended'));
          }
          onDone?.();
        },
        onError: error => {
          const { message, reference } = failureCopy(error, t('detail.extendTrialFailed'));
          trialError.show(message, reference);
        },
      },
    );
  }

  function openAction(est: AdminEstablishment, type: ActionType) {
    // Every suspension starts from the defaults, never from the last one chosen.
    setSuspension(DEFAULT_SUSPENSION_CHOICE);
    setActionDialog({ open: true, type, establishment: est });
  }

  function handleConfirmAction(reason?: string) {
    if (!actionDialog) return;
    const { type, establishment } = actionDialog;

    if (type === 'approve' || type === 'reject') {
      approveMutation.mutate(
        {
          id: establishment.id,
          payload: {
            approved: type === 'approve',
            ...(reason ? { reason } : {}),
            sendNotification: true,
          },
        },
        { onSuccess: () => setActionDialog(null) },
      );
    } else {
      const statusMap: Partial<Record<ActionType, EstablishmentStatus>> = {
        suspend: EstablishmentStatus.SUSPENDED,
        reactivate: EstablishmentStatus.ACTIVE,
      };
      statusMutation.mutate(
        {
          id: establishment.id,
          payload: {
            status: statusMap[type]!,
            reason: reason ?? '',
            ...(type === 'suspend'
              ? {
                  suspensionKind: suspension.kind,
                  openOrders: effectiveOpenOrders(suspension),
                }
              : {}),
          },
        },
        { onSuccess: () => setActionDialog(null) },
      );
    }
  }

  const establishments = list?.establishments ?? [];
  const total = list?.total ?? 0;
  const totalPages = list?.totalPages ?? 1;

  const pendingCount = overview?.pending ?? pending?.length ?? 0;

  const columns: ColumnDef<AdminEstablishment>[] = [
    {
      key: 'name',
      header: t('columns.name'),
      render: est => (
        <div className='flex items-center gap-2.5'>
          <div className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-violet-50'>
            <Building2 className='size-4 text-violet-600' />
          </div>
          <div>
            <p className='text-xs font-medium'>{est.name}</p>
            {est.isVerified && (
              <p className='text-[10px] text-emerald-600'>{t('detail.verified')}</p>
            )}
          </div>
        </div>
      ),
    },
    {
      key: 'type',
      header: t('columns.type'),
      render: est => <span className='text-xs text-muted-foreground'>{typeLabel(est.type)}</span>,
    },
    {
      key: 'status',
      header: t('columns.status'),
      render: est => <StatusBadge status={est.status} variant='establishment' />,
    },
    {
      key: 'city',
      header: t('columns.city'),
      render: est => (
        <span className='text-xs text-muted-foreground'>{est.address.city || MISSING_COUNT}</span>
      ),
    },
    {
      key: 'rating',
      header: t('columns.rating'),
      render: est =>
        est.totalReviews > 0 ? (
          <div className='flex items-center gap-xs'>
            <Star className='size-3 fill-amber-400 text-amber-400' />
            <span className='text-xs tabular-nums'>{fmt.decimal(est.averageRating, 1)}</span>
          </div>
        ) : (
          <span className='text-xs text-muted-foreground'>{MISSING_COUNT}</span>
        ),
    },
    {
      key: 'lastActivity',
      header: t('columns.lastActivity'),
      render: est => {
        const { dot, text } = activityTone(est.lastActivityAt);
        return (
          <div className='flex items-center gap-1.5'>
            <span className={`size-1.5 shrink-0 rounded-full ${dot}`} />
            <span className={`text-xs tabular-nums ${text}`}>
              {lastActivityLabel(est.lastActivityAt)}
            </span>
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: t('columns.actions'),
      render: est => (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant='ghost' size='sm' className='h-9 w-9 p-0'>
              <Ellipsis className='size-3.5' />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end' className='w-36'>
            <DropdownMenuItem onClick={() => setSelectedId(est.id)}>
              <Eye className='me-sm size-3.5' />
              {t('actions.view')}
            </DropdownMenuItem>
            {est.status === EstablishmentStatus.PENDING && (
              <>
                <DropdownMenuItem
                  className='text-emerald-600'
                  onClick={() => openAction(est, 'approve')}
                >
                  <CircleCheckBig className='me-sm size-3.5' />
                  {t('actions.approve')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className='text-rose-600'
                  onClick={() => openAction(est, 'reject')}
                >
                  <CircleX className='me-sm size-3.5' />
                  {t('actions.reject')}
                </DropdownMenuItem>
              </>
            )}
            {est.status === EstablishmentStatus.ACTIVE && (
              <DropdownMenuItem
                className='text-orange-600'
                onClick={() => openAction(est, 'suspend')}
              >
                {t('actions.suspend')}
              </DropdownMenuItem>
            )}
            {est.status === EstablishmentStatus.SUSPENDED && (
              <DropdownMenuItem
                className='text-emerald-600'
                onClick={() => openAction(est, 'reactivate')}
              >
                {t('actions.reactivate')}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];

  const overviewStats = [
    { label: t('totalEstablishments'), value: overview?.total ?? total, color: 'text-violet-600' },
    { label: t('activeEstablishments'), value: overview?.active ?? 0, color: 'text-emerald-600' },
    {
      label: t('activeLastThirtyDays'),
      value: overview?.activeLastThirtyDays ?? 0,
      color: 'text-teal-600',
    },
    { label: t('pendingEstablishments'), value: pendingCount, color: 'text-amber-600' },
    {
      label: t('suspendedEstablishments'),
      value: overview?.suspended ?? 0,
      color: 'text-orange-600',
    },
    { label: t('rejectedEstablishments'), value: overview?.rejected ?? 0, color: 'text-rose-600' },
  ];

  const isPending = approveMutation.isPending || statusMutation.isPending;
  // Annotated with local types so the used-keys scanner, which resolves no
  // imports (useState included), still sees every literal key it can hold.
  const actionCopy: (typeof ACTION_COPY)[ActionType] | null = actionDialog
    ? ACTION_COPY[actionDialog.type]
    : null;

  return (
    <div className='space-y-xl'>
      {/* Header + Stats */}
      <div className='flex flex-col gap-lg sm:flex-row sm:items-start sm:justify-between'>
        <div>
          <h1 className='text-xl font-bold tracking-tight'>{t('title')}</h1>
          <p className='mt-xxs text-sm text-muted-foreground'>{t('description')}</p>
        </div>
        <div className='flex flex-wrap gap-sm'>
          {overviewStats.map(stat => (
            <div
              key={stat.label}
              className='flex items-center gap-1.5 rounded-lg border border-border/60 bg-card px-2.5 py-1.5'
            >
              <span className={`text-xs font-semibold tabular-nums ${stat.color}`}>
                {stat.value}
              </span>
              <span className='text-xs text-muted-foreground'>{stat.label}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Pending Approvals Section */}
      {pendingCount > 0 && (
        <Alert className='border-amber-300 bg-amber-50/60 dark:bg-amber-950/10'>
          <AlertDescription>
            <div className='space-y-md'>
              <button
                onClick={() => setPendingExpanded(e => !e)}
                className='flex w-full items-center justify-between text-sm font-semibold text-amber-800 dark:text-amber-300'
              >
                <span>
                  {t('pendingSection')} ({pendingCount})
                </span>
                {pendingExpanded ? (
                  <ChevronUp className='size-4' />
                ) : (
                  <ChevronDown className='size-4' />
                )}
              </button>
              {pendingExpanded && (
                <>
                  <p className='text-xs text-amber-700/70'>{t('pendingSectionDescription')}</p>
                  {loadingPending ? (
                    <AdminPendingCardsSkeleton count={3} />
                  ) : (
                    <div className='grid gap-sm sm:grid-cols-2 lg:grid-cols-3'>
                      {(pending ?? []).map(est => (
                        <div
                          key={est.id}
                          className='rounded-lg border border-amber-200 bg-white/70 p-md dark:bg-amber-950/20'
                        >
                          <div className='flex items-start justify-between gap-sm'>
                            <div className='min-w-0'>
                              <p className='truncate text-xs font-semibold'>{est.name}</p>
                              <p className='text-[10px] text-muted-foreground'>
                                {typeLabel(est.type)}
                                {est.address.city ? ` · ${est.address.city}` : ''}
                              </p>
                              <p className='mt-xxs text-[10px] text-muted-foreground/70'>
                                {fmt.relative(est.createdAt) ?? MISSING_COUNT}
                              </p>
                              <div className='mt-xs empty:hidden'>
                                <LocationSourceBadge source={est.locationSource} />
                              </div>
                            </div>
                            <button
                              onClick={() => setSelectedId(est.id)}
                              className='mt-xxs shrink-0 text-[10px] text-indigo-600 hover:underline'
                            >
                              {t('actions.view')}
                            </button>
                          </div>
                          <div className='mt-2.5 flex gap-sm'>
                            <Button
                              size='sm'
                              className='flex-1 bg-emerald-600 text-xs hover:bg-emerald-700'
                              onClick={() => openAction(est, 'approve')}
                            >
                              <CircleCheckBig className='me-1.5 size-3' />
                              {t('actions.approve')}
                            </Button>
                            <Button
                              size='sm'
                              variant='outline'
                              className='flex-1 border-rose-300 text-xs text-rose-600 hover:bg-rose-50'
                              onClick={() => openAction(est, 'reject')}
                            >
                              <CircleX className='me-1.5 size-3' />
                              {t('actions.reject')}
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </AlertDescription>
        </Alert>
      )}

      {/* Main Table */}
      <AdminDataTable
        columns={columns}
        data={establishments}
        isLoading={loadingList}
        page={params.page ?? 1}
        totalPages={totalPages}
        total={total}
        onPageChange={p => setParams(prev => ({ ...prev, page: p }))}
        searchValue={searchInput}
        searchPlaceholder={t('searchPlaceholder')}
        onSearchChange={handleSearchChange}
        filterSlot={
          <>
            <Select onValueChange={handleStatusFilter} defaultValue='all'>
              <SelectTrigger className='h-7 w-28 text-xs'>
                <SelectValue placeholder={t('filterStatus')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='all'>{t('allStatuses')}</SelectItem>
                <SelectItem value={EstablishmentStatus.ACTIVE}>{tStatus('active')}</SelectItem>
                <SelectItem value={EstablishmentStatus.PENDING}>{tStatus('pending')}</SelectItem>
                <SelectItem value={EstablishmentStatus.SUSPENDED}>
                  {tStatus('suspended')}
                </SelectItem>
                <SelectItem value={EstablishmentStatus.REJECTED}>{tStatus('rejected')}</SelectItem>
                <SelectItem value={EstablishmentStatus.INACTIVE}>{tStatus('inactive')}</SelectItem>
              </SelectContent>
            </Select>
            <Select onValueChange={handleTypeFilter} defaultValue='all'>
              <SelectTrigger className='h-7 w-32 text-xs'>
                <SelectValue placeholder={t('filterType')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='all'>{t('allTypes')}</SelectItem>
                {ESTABLISHMENT_TYPES.map(type => (
                  <SelectItem key={type} value={type}>
                    {typeLabel(type)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        }
        emptyIcon={Building2}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyDescription')}
      />

      {/* Detail Sheet */}
      <Sheet open={!!selectedId} onOpenChange={open => !open && setSelectedId(null)}>
        <SheetContent className='w-full overflow-y-auto sm:max-w-lg'>
          {/* SheetTitle required by Radix for accessibility even when loading */}
          {loadingDetail && <SheetTitle className='sr-only'>{t('detail.loading')}</SheetTitle>}
          {loadingDetail ? (
            <AdminDetailSheetSkeleton />
          ) : detail ? (
            <div className='space-y-xl py-2xl'>
              {/* Header */}
              <SheetHeader>
                <div className='flex items-start gap-md'>
                  <div className='flex size-12 shrink-0 items-center justify-center rounded-xl bg-violet-50'>
                    <Building2 className='size-6 text-violet-600' />
                  </div>
                  <div>
                    <SheetTitle className='text-base'>{detail.name}</SheetTitle>
                    <p className='mt-xxs text-xs text-muted-foreground'>{typeLabel(detail.type)}</p>
                    <div className='mt-1.5 flex gap-1.5'>
                      <StatusBadge status={detail.status} variant='establishment' />
                      {detail.isVerified && (
                        <span className='inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-sm py-xxs text-xs font-medium text-emerald-700'>
                          {t('detail.verified')}
                        </span>
                      )}
                      <LocationSourceBadge source={detail.locationSource} />
                    </div>
                  </div>
                </div>
              </SheetHeader>

              {/* Tabs: Info / Stats / Activity */}
              <Tabs defaultValue='info'>
                <TabsList className='h-8 w-full'>
                  <TabsTrigger value='info' className='flex-1 text-xs'>
                    {t('detail.tabs.info')}
                  </TabsTrigger>
                  <TabsTrigger value='stats' className='flex-1 text-xs'>
                    {t('detail.tabs.stats')}
                  </TabsTrigger>
                  <TabsTrigger value='activity' className='flex-1 text-xs'>
                    {t('detail.tabs.activity')}
                  </TabsTrigger>
                </TabsList>

                {/* Info tab */}
                <TabsContent value='info' className='mt-lg space-y-lg'>
                  {detail.publishingStop && (
                    <PublishingStopPanel establishmentId={detail.id} stop={detail.publishingStop} />
                  )}
                  <div className='space-y-2.5'>
                    {[
                      {
                        label: t('detail.contact'),
                        value: detail.email || MISSING_COUNT,
                        ...(detail.email ? { href: `mailto:${detail.email}` } : {}),
                      },
                      {
                        label: t('detail.phone'),
                        value: detail.phone || MISSING_COUNT,
                        ...(detail.phone ? { href: telHref(detail.phone) } : {}),
                      },
                      {
                        label: t('detail.address'),
                        value:
                          [detail.address.street, detail.address.city, detail.address.country]
                            .filter(Boolean)
                            .join(', ') || MISSING_COUNT,
                      },
                      ...(detail.totalReviews > 0
                        ? [
                            {
                              label: t('detail.ratingLabel'),
                              value: t('detail.ratingSummary', {
                                value: fmt.decimal(detail.averageRating, 1),
                                count: detail.totalReviews,
                              }),
                            },
                          ]
                        : []),
                      {
                        label: t('columns.created'),
                        value: fmt.date(detail.createdAt) ?? MISSING_COUNT,
                      },
                      ...(detail.owner
                        ? [
                            {
                              label: t('detail.owner'),
                              value: `${detail.owner.firstName} ${detail.owner.lastName} · ${detail.owner.email}`,
                              href: `mailto:${detail.owner.email}`,
                            },
                          ]
                        : []),
                    ].map(row => (
                      <div key={row.label} className='flex justify-between gap-lg'>
                        <span className='text-xs text-muted-foreground'>{row.label}</span>
                        <span className='text-end text-xs font-medium'>
                          {row.href ? (
                            <a
                              href={row.href}
                              className='text-primary underline-offset-2 hover:underline'
                            >
                              {row.value}
                            </a>
                          ) : (
                            row.value
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                  <Separator />

                  {/* Activity breakdown */}
                  {(detail.lastOrderAt ?? detail.lastOfferCreatedAt ?? detail.ownerLastLoginAt) && (
                    <div className='space-y-1.5'>
                      <p className='text-[11px] font-medium uppercase tracking-wide text-muted-foreground'>
                        {t('detail.recentActivity')}
                      </p>
                      {[
                        { label: t('detail.lastOrder'), iso: detail.lastOrderAt },
                        { label: t('detail.lastOffer'), iso: detail.lastOfferCreatedAt },
                        { label: t('detail.ownerLogin'), iso: detail.ownerLastLoginAt },
                      ]
                        .filter(r => !!r.iso)
                        .map(({ label, iso }) => {
                          const { dot, text } = activityTone(iso);
                          const timeLabel = lastActivityLabel(iso);
                          return (
                            <div key={label} className='flex items-center justify-between'>
                              <span className='text-xs text-muted-foreground'>{label}</span>
                              <div className='flex items-center gap-1.5'>
                                <span className={`size-1.5 rounded-full ${dot}`} />
                                <span className={`text-xs font-medium tabular-nums ${text}`}>
                                  {timeLabel}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  )}

                  <Separator />

                  {/* ── Subscription / Trial ── */}
                  <div className='space-y-sm'>
                    <p className='text-[11px] font-medium uppercase tracking-wide text-muted-foreground'>
                      {t('detail.subscription')}
                    </p>
                    <div className='rounded-lg border border-border/60 bg-muted/20 px-md py-2.5'>
                      <div className='flex items-center justify-between gap-md'>
                        <div className='flex items-center gap-1.5'>
                          <span
                            className={`size-2 rounded-full ${
                              detail.subscriptionStatus === 'paid'
                                ? 'bg-emerald-500'
                                : detail.subscriptionStatus === 'suspended'
                                  ? 'bg-rose-500'
                                  : 'bg-amber-400'
                            }`}
                          />
                          <span className='text-xs font-medium'>
                            {t(SUBSCRIPTION_STATUS_KEY[detail.subscriptionStatus])}
                          </span>
                        </div>
                        {detail.trialEndsAt && (
                          <span className='text-[10px] tabular-nums text-muted-foreground'>
                            {t('detail.trialEnds', {
                              date: fmt.date(detail.trialEndsAt) ?? MISSING_COUNT,
                            })}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className='flex gap-sm'>
                      {detail.subscriptionStatus === 'trial' && (
                        <Button
                          size='sm'
                          variant='outline'
                          className='flex-1 border-indigo-300 text-xs text-indigo-600 hover:bg-indigo-50'
                          disabled={extendTrialMutation.isPending}
                          onClick={() =>
                            extendTrial(detail.id, {
                              extendByDays: QUICK_TRIAL_DAYS,
                              sendNotification: true,
                            })
                          }
                        >
                          {extendTrialMutation.isPending ? (
                            <LoaderCircle className='me-1.5 size-3 animate-spin' />
                          ) : (
                            <CalendarPlus className='me-1.5 size-3' />
                          )}
                          {t('detail.extendTrialQuick', { days: QUICK_TRIAL_DAYS })}
                        </Button>
                      )}
                      <Button
                        size='sm'
                        variant='outline'
                        className='flex-1 border-indigo-300 text-xs text-indigo-600 hover:bg-indigo-50'
                        onClick={() => setExtendTrialOpen(true)}
                      >
                        <CalendarClock className='me-1.5 size-3' />
                        {t('detail.extendTrial')}
                      </Button>
                      <Button
                        size='sm'
                        variant='outline'
                        className='flex-1 border-emerald-300 text-xs text-emerald-600 hover:bg-emerald-50'
                        disabled={detail.subscriptionStatus === 'paid'}
                        onClick={() => setMarkPaidConfirmOpen(true)}
                      >
                        <BadgeCheck className='me-1.5 size-3' />
                        {t('detail.markAsPaid')}
                      </Button>
                    </div>
                  </div>

                  <Separator />
                  <div className='flex flex-col gap-sm'>
                    {!detail.isVerified && (
                      <Button
                        size='sm'
                        variant='outline'
                        className='border-indigo-300 text-indigo-600 hover:bg-indigo-50'
                        disabled={verifyDocsMutation.isPending}
                        onClick={() => verifyDocsMutation.mutate(detail.id)}
                      >
                        {verifyDocsMutation.isPending
                          ? t('detail.verifying')
                          : t('detail.verifyDocuments')}
                      </Button>
                    )}
                    {detail.status === EstablishmentStatus.PENDING && (
                      <>
                        <Button
                          size='sm'
                          className='bg-emerald-600 hover:bg-emerald-700'
                          onClick={() => openAction(detail, 'approve')}
                        >
                          {t('actions.approve')}
                        </Button>
                        <Button
                          size='sm'
                          variant='outline'
                          className='border-rose-300 text-rose-600 hover:bg-rose-50'
                          onClick={() => openAction(detail, 'reject')}
                        >
                          {t('actions.reject')}
                        </Button>
                      </>
                    )}
                    {detail.status === EstablishmentStatus.ACTIVE && (
                      <Button
                        size='sm'
                        variant='outline'
                        className='border-orange-300 text-orange-600 hover:bg-orange-50'
                        onClick={() => openAction(detail, 'suspend')}
                      >
                        {t('actions.suspend')}
                      </Button>
                    )}
                    {detail.status === EstablishmentStatus.SUSPENDED && (
                      <Button
                        size='sm'
                        variant='outline'
                        className='border-emerald-300 text-emerald-600 hover:bg-emerald-50'
                        onClick={() => openAction(detail, 'reactivate')}
                      >
                        {t('actions.reactivate')}
                      </Button>
                    )}
                  </div>
                </TabsContent>

                {/* Activity tab */}
                <TabsContent value='activity' className='mt-lg'>
                  {loadingActivity ? (
                    <div className='space-y-sm'>
                      {[...Array(5)].map((_, i) => (
                        <Skeleton key={i} className='h-12 rounded-lg' />
                      ))}
                    </div>
                  ) : estActivity && estActivity.length > 0 ? (
                    <div className='space-y-0 divide-y divide-border/40'>
                      {estActivity.map(entry => (
                        <div key={entry.id} className='flex items-start gap-2.5 py-2.5 first:pt-0'>
                          <div className='mt-xxs flex size-6 shrink-0 items-center justify-center rounded-full bg-muted'>
                            <Star className='size-3 text-muted-foreground' />
                          </div>
                          <div className='min-w-0 flex-1'>
                            <p className='text-xs font-medium'>{actionLabel(entry.action)}</p>
                            <p className='text-[10px] text-muted-foreground'>
                              {entry.adminEmail || MISSING_COUNT}
                              {entry.reason ? ` · ${entry.reason}` : ''}
                            </p>
                          </div>
                          <span className='shrink-0 text-[10px] tabular-nums text-muted-foreground/70'>
                            {fmt.relative(entry.timestamp) ?? MISSING_COUNT}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className='py-4xl text-center text-sm text-muted-foreground'>
                      {t('detail.noActivity')}
                    </p>
                  )}
                </TabsContent>

                {/* Stats tab */}
                <TabsContent value='stats' className='mt-lg'>
                  {loadingStats ? (
                    <div className='grid grid-cols-2 gap-md'>
                      {[...Array(6)].map((_, i) => (
                        <Skeleton key={i} className='h-20 rounded-lg' />
                      ))}
                    </div>
                  ) : estStats ? (
                    <div className='space-y-lg'>
                      <div className='grid grid-cols-2 gap-md'>
                        {[
                          {
                            label: t('detail.stats.totalOrders'),
                            value: fmt.count(estStats.totalOrders),
                          },
                          {
                            label: t('detail.stats.completedOrders'),
                            value: fmt.count(estStats.completedOrders),
                            color: 'text-success',
                          },
                          {
                            label: t('detail.stats.cancelledOrders'),
                            value: fmt.count(estStats.cancelledOrders),
                          },
                          {
                            label: t('detail.stats.completionRate'),
                            value: fmt.percent(estStats.completionRate / 100),
                            color: 'text-success',
                          },
                          {
                            label: t('detail.stats.totalRevenue'),
                            value: fmt.money(estStats.totalRevenue),
                            color: 'text-primary',
                          },
                          {
                            label: t('detail.stats.averageOrderValue'),
                            value: fmt.money(estStats.averageOrderValue),
                          },
                        ].map(({ label, value, color }) => (
                          <div
                            key={label}
                            className='rounded-lg border border-border/60 px-md py-md'
                          >
                            <p className='text-[10px] text-muted-foreground'>{label}</p>
                            <p className={`mt-xxs text-base font-bold tabular-nums ${color ?? ''}`}>
                              {value}
                            </p>
                          </div>
                        ))}
                      </div>
                      <Separator />
                      <div>
                        <p className='mb-sm text-[11px] font-medium uppercase tracking-wide text-muted-foreground'>
                          {t('detail.stats.offers')}
                        </p>
                        <div className='grid grid-cols-2 gap-sm text-xs'>
                          {[
                            { label: t('detail.stats.totalOffers'), value: estStats.totalOffers },
                            { label: t('detail.stats.activeOffers'), value: estStats.activeOffers },
                            {
                              label: t('detail.stats.soldOutOffers'),
                              value: estStats.soldOutOffers,
                            },
                            {
                              label: t('detail.stats.expiredOffers'),
                              value: estStats.expiredOffers,
                            },
                          ].map(({ label, value }) => (
                            <div
                              key={label}
                              className='flex justify-between rounded bg-muted/40 px-2.5 py-1.5'
                            >
                              <span className='text-muted-foreground'>{label}</span>
                              <span className='font-medium tabular-nums'>{fmt.count(value)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div>
                        <p className='mb-sm text-[11px] font-medium uppercase tracking-wide text-muted-foreground'>
                          {t('detail.stats.reviews')}
                        </p>
                        <div className='flex items-center gap-md rounded-lg bg-muted/40 px-md py-2.5'>
                          <Star className='size-4 fill-amber-400 text-amber-400' />
                          <span className='text-sm font-bold'>
                            {fmt.decimal(detail.averageRating, 1)}
                          </span>
                          <span className='text-xs text-muted-foreground'>
                            {t('detail.stats.reviewsFrom', { count: detail.totalReviews })}
                          </span>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className='py-4xl text-center text-sm text-muted-foreground'>
                      {t('detail.stats.empty')}
                    </p>
                  )}
                </TabsContent>
              </Tabs>
            </div>
          ) : detailFailed ? (
            <div className='flex flex-col items-center justify-center gap-md py-5xl text-center'>
              <SheetTitle className='text-sm font-medium'>
                {detailNotFound ? t('detail.notFound') : t('detail.loadFailed')}
              </SheetTitle>
              <CircleAlert className='size-10 text-muted-foreground/40' />
              <p className='max-w-xs text-xs text-muted-foreground'>
                {detailFailure?.message ?? t('detail.notFoundBody')}
              </p>
              <FailureReference reference={detailFailure?.reference ?? null} />
              {!detailNotFound && (
                <Button variant='outline' size='sm' onClick={() => void refetchDetail()}>
                  {tCommon('retry')}
                </Button>
              )}
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      {/* Extend Trial Dialog */}
      {detail && (
        <ExtendTrialDialog
          open={extendTrialOpen}
          onOpenChange={setExtendTrialOpen}
          {...(detail.trialEndsAt ? { currentTrialEndsAt: detail.trialEndsAt } : {})}
          isLoading={extendTrialMutation.isPending}
          onConfirm={payload => extendTrial(detail.id, payload, () => setExtendTrialOpen(false))}
        />
      )}

      {/* Mark as Paid confirm */}
      {detail && (
        <ConfirmActionDialog
          open={markPaidConfirmOpen}
          onOpenChange={setMarkPaidConfirmOpen}
          title={t('markPaid.title')}
          description={t('markPaid.description')}
          confirmLabel={t('markPaid.confirm')}
          variant='default'
          isLoading={markPaidMutation.isPending}
          onConfirm={reason =>
            markPaidMutation.mutate(
              {
                id: detail.id,
                payload: { sendNotification: true, ...(reason ? { adminNotes: reason } : {}) },
              },
              { onSuccess: () => setMarkPaidConfirmOpen(false) },
            )
          }
          reasonConfig={{
            label: t('markPaid.notesLabel'),
            placeholder: t('markPaid.notesPlaceholder'),
          }}
        />
      )}

      {/* Confirm Dialog */}
      {actionDialog && actionCopy && (
        <ConfirmActionDialog
          open={actionDialog.open}
          onOpenChange={open => !open && setActionDialog(null)}
          title={t(actionCopy.title)}
          description={t(actionCopy.description)}
          confirmLabel={t(actionCopy.confirm)}
          variant={actionCopy.variant}
          isLoading={isPending}
          onConfirm={handleConfirmAction}
          {...(actionCopy.reason
            ? {
                reasonConfig: {
                  label: t(actionCopy.reason.label),
                  placeholder: t(actionCopy.reason.placeholder),
                  required: actionCopy.reason.required,
                },
              }
            : {})}
        >
          {actionDialog.type === 'suspend' && (
            <SuspensionOptions value={suspension} onChange={setSuspension} disabled={isPending} />
          )}
        </ConfirmActionDialog>
      )}
    </div>
  );
}
