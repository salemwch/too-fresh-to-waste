'use client';

import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Check, ExternalLink, LoaderCircle, Share2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Badge, Button } from '@foodwaste/ui';
import { approvableKinds, SocialPostRefusalReason, SocialPostStatus } from '@foodwaste/shared';

import { AdminDataTable, type ColumnDef } from '@/components/dashboard/admin/admin-data-table';
import { AdminErrorState } from '@/components/dashboard/admin/admin-error-state';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useDecideSocialPost, useSocialPostQueue } from '@/hooks/use-admin';
import { actionErrorToast } from '@/lib/action-error-toast';
import { formatDateTime } from '@/lib/format';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { cn } from '@/lib/utils';
import type {
  SocialPostKindValue,
  SocialPostQueueItem,
  SocialPostRefusalReasonValue,
  SocialPostStatusValue,
} from '@/types/admin';

/** Frozen so an empty result never hands the table a fresh array identity. */
const NO_POSTS: readonly SocialPostQueueItem[] = Object.freeze([]);

const TABS: readonly SocialPostStatusValue[] = [
  SocialPostStatus.PENDING,
  SocialPostStatus.APPROVED,
  SocialPostStatus.REFUSED,
];

/** Nothing to offer while no approval is open. */
const NO_KINDS: readonly SocialPostKindValue[] = Object.freeze([]);

const REASONS: readonly SocialPostRefusalReasonValue[] = Object.values(SocialPostRefusalReason);

/** Brand names, written as each platform writes itself in every language. */
const PLATFORM_NAMES: Readonly<Record<string, string>> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  x: 'X',
  linkedin: 'LinkedIn',
};

/**
 * DESIGN.md §2.5: a solid fill with its approved foreground, never the
 * `bg-X/10` tint (it fails AA for warning and success). `secondary-foreground`
 * is the dark ink in both themes.
 */
const STATUS_FILL: Readonly<Record<SocialPostStatusValue, string>> = {
  [SocialPostStatus.PENDING]: 'bg-warning text-secondary-foreground',
  [SocialPostStatus.APPROVED]: 'bg-success text-white',
  [SocialPostStatus.REFUSED]: 'bg-error text-white',
};

const decisionError = actionErrorToast('admin-social-post-decision-error');

/**
 * The server parsed the link as an https post on one of our platforms before
 * storing it; checked again here so a row can never become a `javascript:`
 * link, whatever reaches the database.
 */
const isSafeLink = (url: string): boolean => url.startsWith('https://');

type Approving = { item: SocialPostQueueItem; kind: SocialPostKindValue };
type Refusing = { item: SocialPostQueueItem; reason: SocialPostRefusalReasonValue | null };

/**
 * Social post moderation: the links customers send for a bag they saved.
 *
 * Waiting is a backlog worked oldest first; approved and refused are a record,
 * newest decision first (the backend sorts both). Approving asks which kind
 * to pay, defaulting to what the customer sent, and offers only the kinds the
 * server accepts for it (`approvableKinds`): a "video" that is a photo is
 * approved as a photo rather than refused, never a photo as a video. Refusing
 * needs one of the reasons the customer is told in their language.
 */
export function SocialPostsPanel() {
  const t = useTranslations('adminSocialPosts');
  const locale = useLocale();

  const [tab, setTab] = useState<SocialPostStatusValue>(SocialPostStatus.PENDING);
  const [page, setPage] = useState(1);
  const [approving, setApproving] = useState<Approving | null>(null);
  const [refusing, setRefusing] = useState<Refusing | null>(null);

  const { data, isLoading, isError, error, isPlaceholderData, refetch } = useSocialPostQueue(
    tab,
    page,
  );
  const decide = useDecideSocialPost();
  const failureCopy = useFailureCopy();
  const listFailure = isError ? failureCopy(error, t('error.body')) : null;

  // Deciding the last links of the last page shrinks the list under it: go to
  // the page that is now last, rather than show "nothing to check" over a list
  // that still has links. Set during render, as React advises for state that
  // follows other data: an effect would paint the empty page first.
  // https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes
  const lastPage = data && !isPlaceholderData ? Math.max(1, data.totalPages) : null;
  if (lastPage !== null && page > lastPage) setPage(lastPage);

  const rows = data?.items ?? NO_POSTS;

  const changeTab = useCallback((next: SocialPostStatusValue) => {
    setTab(next);
    // A page number from one list is meaningless in another.
    setPage(1);
  }, []);

  const closeDialogs = useCallback(() => {
    setApproving(null);
    setRefusing(null);
  }, []);

  const onDecided = useCallback(
    (message: string) => {
      decisionError.clear();
      toast.success(message);
      closeDialogs();
    },
    [closeDialogs],
  );

  const onFailed = useCallback(
    (error: unknown) => {
      // A 409 (another moderator decided first) carries its own message; the
      // queue refetches either way, so the row leaves the list.
      const { message, reference } = failureCopy(error, t('toast.failed'));
      decisionError.show(message, reference);
      closeDialogs();
    },
    [closeDialogs, failureCopy, t],
  );

  const confirmApprove = useCallback(() => {
    if (!approving || !data) return;
    const points = data.points[approving.kind];
    decide.mutate(
      { claimId: approving.item.id, approve: true, kind: approving.kind },
      { onSuccess: () => onDecided(t('toast.approved', { points })), onError: onFailed },
    );
  }, [approving, data, decide, onDecided, onFailed, t]);

  const confirmRefuse = useCallback(() => {
    // Narrows the reason; the confirm button stays disabled until one is chosen, so
    // this return is unreachable from the dialog.
    if (!refusing?.reason) return;
    decide.mutate(
      { claimId: refusing.item.id, approve: false, reason: refusing.reason },
      { onSuccess: () => onDecided(t('toast.refused')), onError: onFailed },
    );
  }, [refusing, decide, onDecided, onFailed, t]);

  const columns = useMemo<ColumnDef<SocialPostQueueItem>[]>(() => {
    const post: ColumnDef<SocialPostQueueItem> = {
      key: 'post',
      header: t('col.post'),
      render: row => (
        <div className='flex min-w-0 flex-col gap-xxs'>
          <span className='text-sm font-semibold'>{t(`kind.${row.kind}`)}</span>
          {isSafeLink(row.url) ? (
            <a
              href={row.url}
              target='_blank'
              rel='noopener noreferrer'
              className='inline-flex items-center gap-xs text-sm text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
            >
              {t('openPost', { platform: PLATFORM_NAMES[row.platform] ?? row.platform })}
              <ExternalLink aria-hidden='true' className='size-3.5 rtl:-scale-x-100' />
            </a>
          ) : (
            <span className='text-sm text-muted-foreground'>{t('unsafeLink')}</span>
          )}
        </div>
      ),
    };
    const customer: ColumnDef<SocialPostQueueItem> = {
      key: 'customer',
      header: t('col.customer'),
      render: row => <span className='text-sm'>{row.customerName || t('unknownCustomer')}</span>,
    };
    const bag: ColumnDef<SocialPostQueueItem> = {
      key: 'bag',
      header: t('col.bag'),
      render: row => {
        const received = row.receivedAt ? formatDateTime(locale, row.receivedAt) : null;
        return (
          <div className='flex min-w-0 flex-col gap-xxs'>
            <span className='text-sm'>{row.establishmentName || t('unknownShop')}</span>
            <span className='text-xs text-muted-foreground'>
              {t('orderNumber', { number: row.orderNumber })}
              {received ? ` · ${t('receivedAt', { date: received })}` : ''}
            </span>
          </div>
        );
      },
    };
    const sent: ColumnDef<SocialPostQueueItem> = {
      key: 'sent',
      header: t('col.sent'),
      render: row => (
        <span className='text-xs text-muted-foreground tabular-nums'>
          {formatDateTime(locale, row.createdAt)}
        </span>
      ),
    };
    if (tab === SocialPostStatus.PENDING) {
      const actions: ColumnDef<SocialPostQueueItem> = {
        key: 'actions',
        header: t('col.actions'),
        className: 'text-end',
        render: row => (
          <div className='flex items-center justify-end gap-xs'>
            <Button
              type='button'
              size='sm'
              variant='outline'
              onClick={() => setApproving({ item: row, kind: row.kind })}
            >
              <Check aria-hidden='true' className='size-4' />
              <span className='sr-only sm:not-sr-only'>{t('approve')}</span>
            </Button>
            <Button
              type='button'
              size='sm'
              variant='outline'
              className='text-destructive hover:bg-destructive/10'
              onClick={() => setRefusing({ item: row, reason: null })}
            >
              <X aria-hidden='true' className='size-4' />
              <span className='sr-only sm:not-sr-only'>{t('refuse')}</span>
            </Button>
          </div>
        ),
      };
      return [post, customer, bag, sent, actions];
    }
    const decision: ColumnDef<SocialPostQueueItem> = {
      key: 'decision',
      header: t('col.decision'),
      render: row => (
        <div className='flex min-w-0 flex-col items-start gap-xxs'>
          <Badge className={cn('border-transparent', STATUS_FILL[row.status])}>
            {t(`tabs.${row.status}`)}
          </Badge>
          <span className='text-xs text-muted-foreground'>
            {row.status === SocialPostStatus.APPROVED && row.approvedKind
              ? t('approvedAs', {
                  kind: t(`kind.${row.approvedKind}`),
                  points: row.pointsAwarded ?? 0,
                })
              : row.refusalReason
                ? t(`reason.${row.refusalReason}`)
                : null}
          </span>
          {row.decidedAt ? (
            <span className='text-xs text-muted-foreground tabular-nums'>
              {formatDateTime(locale, row.decidedAt)}
            </span>
          ) : null}
        </div>
      ),
    };
    return [post, customer, bag, sent, decision];
  }, [t, locale, tab]);

  const emptyKey = tab === SocialPostStatus.PENDING ? 'pending' : tab;

  return (
    <div className='flex flex-col gap-lg'>
      <div>
        <h2 className='text-lg font-semibold tracking-tight'>{t('title')}</h2>
        <p className='mt-xxs max-w-prose text-sm text-muted-foreground'>{t('subtitle')}</p>
      </div>

      <div className='flex flex-wrap gap-xs' role='group' aria-label={t('title')}>
        {TABS.map(item => (
          <Button
            key={item}
            type='button'
            size='sm'
            variant={tab === item ? 'default' : 'outline'}
            aria-pressed={tab === item}
            onClick={() => changeTab(item)}
          >
            {t(`tabs.${item}`)}
            {tab === item && data ? (
              <Badge variant='secondary' className='ms-xs'>
                {data.total}
              </Badge>
            ) : null}
          </Button>
        ))}
      </div>

      {listFailure ? (
        <AdminErrorState
          variant='block'
          title={t('error.title')}
          description={listFailure.message}
          reference={listFailure.reference}
          retryLabel={t('error.retry')}
          onRetry={() => void refetch()}
        />
      ) : (
        <AdminDataTable
          columns={columns}
          data={rows}
          isLoading={isLoading}
          page={page}
          totalPages={data?.totalPages ?? 1}
          total={data?.total ?? 0}
          onPageChange={setPage}
          emptyIcon={Share2}
          emptyTitle={t(`empty.${emptyKey}Title`)}
          emptyDescription={t(`empty.${emptyKey}Body`)}
        />
      )}

      <Dialog
        open={approving !== null}
        onOpenChange={open => {
          if (!open && !decide.isPending) setApproving(null);
        }}
      >
        <DialogContent className='max-w-md'>
          <DialogHeader>
            <DialogTitle className='text-base'>{t('approveDialog.title')}</DialogTitle>
            <DialogDescription className='text-sm'>
              {t('approveDialog.body', {
                shop: approving?.item.establishmentName || t('unknownShop'),
              })}
            </DialogDescription>
          </DialogHeader>

          {approving && isSafeLink(approving.item.url) ? (
            <a
              href={approving.item.url}
              target='_blank'
              rel='noopener noreferrer'
              className='inline-flex items-center gap-xs text-sm font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
            >
              {t('openPost', {
                platform: PLATFORM_NAMES[approving.item.platform] ?? approving.item.platform,
              })}
              <ExternalLink aria-hidden='true' className='size-3.5 rtl:-scale-x-100' />
            </a>
          ) : null}

          <fieldset className='flex flex-col gap-sm'>
            <legend className='mb-xs text-xs font-medium'>{t('approveDialog.kindLegend')}</legend>
            {(approving ? approvableKinds(approving.item.kind) : NO_KINDS).map(kind => {
              const selected = approving?.kind === kind;
              return (
                <label
                  key={kind}
                  className={cn(
                    'flex cursor-pointer items-center gap-sm rounded-md border px-md py-sm text-sm transition-colors',
                    'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
                    selected ? 'border-primary bg-primary/10' : 'border-input hover:bg-muted',
                  )}
                >
                  <input
                    type='radio'
                    name='social-post-kind'
                    value={kind}
                    checked={selected}
                    onChange={() => setApproving(prev => (prev ? { ...prev, kind } : prev))}
                    className='size-4 accent-primary'
                  />
                  <span className='flex-1 font-medium'>
                    {t('approveDialog.option', {
                      kind: t(`kind.${kind}`),
                      points: data?.points[kind] ?? 0,
                    })}
                  </span>
                  {approving?.item.kind === kind ? (
                    <span className='text-xs text-muted-foreground'>
                      {t('approveDialog.claimed', { kind: t(`kind.${kind}`) })}
                    </span>
                  ) : null}
                </label>
              );
            })}
          </fieldset>

          <DialogFooter className='gap-sm'>
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={decide.isPending}
              onClick={() => setApproving(null)}
            >
              {t('cancel')}
            </Button>
            <Button
              type='button'
              size='sm'
              disabled={decide.isPending || !data}
              onClick={confirmApprove}
            >
              {decide.isPending ? (
                <>
                  <LoaderCircle aria-hidden='true' className='me-sm size-3.5 animate-spin' />
                  {t('saving')}
                </>
              ) : (
                t('approveDialog.confirm', {
                  points: approving && data ? data.points[approving.kind] : 0,
                })
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={refusing !== null}
        onOpenChange={open => {
          if (!open && !decide.isPending) setRefusing(null);
        }}
      >
        <DialogContent className='max-w-md'>
          <DialogHeader>
            <DialogTitle className='text-base'>{t('refuseDialog.title')}</DialogTitle>
            <DialogDescription className='text-sm'>{t('refuseDialog.body')}</DialogDescription>
          </DialogHeader>

          <fieldset className='flex flex-col gap-xs'>
            <legend className='mb-xs text-xs font-medium'>{t('refuseDialog.reasonLegend')}</legend>
            {REASONS.map(reason => {
              const selected = refusing?.reason === reason;
              return (
                <label
                  key={reason}
                  className={cn(
                    'flex cursor-pointer items-center gap-sm rounded-md border px-md py-sm text-sm transition-colors',
                    'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
                    selected
                      ? 'border-destructive bg-destructive/10'
                      : 'border-input hover:bg-muted',
                  )}
                >
                  <input
                    type='radio'
                    name='social-post-refusal-reason'
                    value={reason}
                    checked={selected}
                    onChange={() => setRefusing(prev => (prev ? { ...prev, reason } : prev))}
                    className='size-4 accent-destructive'
                  />
                  <span>{t(`reason.${reason}`)}</span>
                </label>
              );
            })}
          </fieldset>

          <DialogFooter className='gap-sm'>
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={decide.isPending}
              onClick={() => setRefusing(null)}
            >
              {t('cancel')}
            </Button>
            <Button
              type='button'
              size='sm'
              variant='destructive'
              disabled={decide.isPending || !refusing?.reason}
              onClick={confirmRefuse}
            >
              {decide.isPending ? (
                <>
                  <LoaderCircle aria-hidden='true' className='me-sm size-3.5 animate-spin' />
                  {t('saving')}
                </>
              ) : (
                t('refuseDialog.confirm')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
