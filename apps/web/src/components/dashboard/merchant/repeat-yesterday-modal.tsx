'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Check, PenLine, RefreshCw, TriangleAlert } from 'lucide-react';
import { cn } from '@foodwaste/ui';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ReactivateModal } from '@/components/dashboard/merchant/reactivate-modal';
import {
  MIN_WINDOW_MINUTES,
  UNTIL_TIMES,
  untilTooSoon,
} from '@/components/dashboard/merchant/reactivate-window';
import {
  REPEAT_MAX_QUANTITY,
  REPEAT_MIN_QUANTITY,
  clampQuantity,
  initialRows,
  parseQuantity,
  publishRow,
  rowBlocked,
  rowsToPublish,
  type RepeatRow,
  type RowState,
} from '@/components/dashboard/merchant/repeat-yesterday';
import {
  dashboardKeys,
  invalidateOfferCaches,
  useReactivateOffer,
} from '@/hooks/use-merchant-dashboard';
import { tunisNow } from '@/lib/tunis-clock';
import { useFormat } from '@/lib/use-format';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { FailureReference } from '@/components/failure-reference';
import { dashboardService } from '@/services/dashboard.service';
import type { OfferShortcut } from '@/types/dashboard';

interface RepeatYesterdayModalProps {
  /** Yesterday's offers when the dialog opened: kept as they were while it is open. */
  yesterday: readonly OfferShortcut[];
  truncated: boolean;
  /** When that list was fetched (ms): its Tunisia day is the day it is "yesterday" of. */
  fetchedAt: number;
  /** The owner has several shops: each row names its own. */
  multiShop: boolean;
  onClose: () => void;
  /** The Tunisia day changed since the list was fetched: fetch it again and reopen. */
  onReload: () => void;
  /** A refused reactivation from a row's Edit: the page's own error toast. */
  onEditError: (error: unknown) => void;
}

/**
 * The reviewed "Repeat yesterday": yesterday's offers, each with its own
 * quantity and window (today, from now), published one after the other.
 *
 * The rows are a snapshot of what the page held when the dialog opened: a
 * published offer leaves yesterday's list on the next fetch, and a row must
 * not vanish under the merchant's eyes. A row's Edit swaps this dialog for the
 * single reactivate dialog (never one modal on top of another, DESIGN.md
 * §13.5) and comes back to it.
 */
const IDLE: RowState = Object.freeze({ kind: 'idle' });

export function RepeatYesterdayModal({
  yesterday,
  truncated,
  fetchedAt,
  multiShop,
  onClose,
  onReload,
  onEditError,
}: RepeatYesterdayModalProps) {
  const tm = useTranslations('dashboard.merchantOffers');
  const fmt = useFormat();
  const failureCopy = useFailureCopy();
  const queryClient = useQueryClient();
  const reactivate = useReactivateOffer();

  const [rows, setRows] = useState<RepeatRow[]>(() => initialRows(yesterday, new Date()));
  const [running, setRunning] = useState(false);
  const [editing, setEditing] = useState<OfferShortcut | null>(null);
  const [dayChanged, setDayChanged] = useState(false);
  // The Tunisia day the list is "yesterday" of: a run on any other day sends nothing.
  const [snapshotDay] = useState(() => tunisNow(new Date(fetchedAt)).day);
  // One click, one run: a second click lands before React disables the button.
  const runningRef = useRef(false);
  // Gone (closed, or the list it was opened on went away): the run sends no more.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const patchRow = useCallback((id: string, patch: Partial<RepeatRow>) => {
    setRows(current => current.map(r => (r.offer.id === id ? { ...r, ...patch } : r)));
  }, []);
  const setState = useCallback(
    (id: string, state: RowState) => patchRow(id, { state }),
    [patchRow],
  );
  // The merchant changing a row clears its "not sent": it is theirs to send again.
  const editRow = useCallback((id: string, patch: Partial<RepeatRow>) => {
    setRows(current =>
      current.map(r =>
        r.offer.id !== id
          ? r
          : {
              ...r,
              ...patch,
              ...(r.state.kind === 'failed' && r.state.notSent ? { state: IDLE } : {}),
            },
      ),
    );
  }, []);

  const targets = useMemo(() => rowsToPublish(rows), [rows]);
  const isRetry = targets.some(r => r.state.kind === 'failed');
  const now = new Date();
  const anyBlocked = targets.some(r => rowBlocked(r, now));
  const selected = rows.filter(r => r.selected);
  const totalBags = selected.reduce(
    (sum, r) => sum + (r.quantity === null ? 0 : clampQuantity(r.quantity)),
    0,
  );
  const publishedCount = rows.filter(r => r.state.kind === 'published').length;

  const publish = useCallback(async () => {
    if (runningRef.current) return;
    const batch = rowsToPublish(rows);
    if (batch.length === 0) return;
    runningRef.current = true;
    setRunning(true);
    let anyPublished = false;
    const shortcutsKey = [...dashboardKeys.all, 'offer-shortcuts'] as const;
    // One after the other: each call starts once the one before has settled,
    // and is sent with the instant it actually leaves.
    for (const row of batch) {
      if (!mountedRef.current) return;
      const instant = new Date();
      // Past Tunisia midnight, "yesterday" is another day: '00:00' would close
      // a day late, and the list no longer holds yesterday's offers.
      if (tunisNow(instant).day !== snapshotDay) {
        setDayChanged(true);
        break;
      }
      setState(row.offer.id, { kind: 'publishing' });
      const state = await publishRow(row, {
        now: () => instant,
        reactivate: (id, payload) => dashboardService.reactivateOffer(id, payload),
        readBack: async id => {
          const response = await dashboardService.getOffer(id);
          return response.data.data;
        },
        refreshShortcuts: () => void queryClient.invalidateQueries({ queryKey: shortcutsKey }),
        describeFailure: error => failureCopy(error, tm('actionFailed')),
      });
      if (state.kind === 'published') anyPublished = true;
      setState(row.offer.id, state);
    }
    runningRef.current = false;
    setRunning(false);
    if (anyPublished) invalidateOfferCaches(queryClient);
  }, [rows, setState, queryClient, snapshotDay, failureCopy, tm]);

  const close = useCallback(() => {
    if (runningRef.current) return;
    if (rows.some(r => r.state.kind === 'published')) invalidateOfferCaches(queryClient);
    onClose();
  }, [rows, queryClient, onClose]);

  if (editing) {
    return (
      <ReactivateModal
        offer={editing}
        // While its reactivation is in flight it cannot be closed, so this
        // dialog's run can never send the same offer a second time.
        isPending={reactivate.isPending}
        onClose={() => setEditing(null)}
        onConfirm={payload => {
          reactivate.mutate(
            { offerId: editing.id, payload },
            {
              onSuccess: () => {
                // Its window is the single dialog's, so it leaves the summary.
                patchRow(editing.id, {
                  state: { kind: 'published' },
                  selected: false,
                  editedElsewhere: true,
                });
                setEditing(null);
              },
              onError: onEditError,
            },
          );
        }}
      />
    );
  }

  return (
    <Dialog open onOpenChange={open => (open ? undefined : close())}>
      <DialogContent
        className='max-h-[90vh] overflow-y-auto'
        closeDisabled={running}
        closeLabel={tm('repeatClose')}
        onEscapeKeyDown={e => {
          if (runningRef.current) e.preventDefault();
        }}
        onPointerDownOutside={e => {
          if (runningRef.current) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{tm('repeatTitle')}</DialogTitle>
          <DialogDescription>{tm('repeatDescription')}</DialogDescription>
        </DialogHeader>

        {truncated && (
          <p className='text-xs text-slate-600'>
            {tm('repeatTruncated', { count: yesterday.length })}
          </p>
        )}

        <ul className='space-y-sm' aria-busy={running}>
          {rows.map(row => (
            <RepeatRowItem
              key={row.offer.id}
              row={row}
              running={running}
              multiShop={multiShop}
              priceLabel={fmt.money(row.offer.pricing.discountedPrice, row.offer.pricing.currency)}
              onToggle={selectedNow => patchRow(row.offer.id, { selected: selectedNow })}
              onQuantity={quantity => editRow(row.offer.id, { quantity })}
              onUntil={until => editRow(row.offer.id, { until })}
              onEdit={() => setEditing(row.offer)}
            />
          ))}
        </ul>

        <section aria-labelledby='repeat-summary-title' className='rounded-lg bg-slate-50 p-md'>
          <h3 id='repeat-summary-title' className='text-xs font-semibold text-slate-700'>
            {tm('repeatSummaryTitle')}
          </h3>
          {selected.length === 0 ? (
            <p className='text-xs text-slate-500 mt-xs'>{tm('repeatSummaryEmpty')}</p>
          ) : (
            <>
              <ul className='mt-xs space-y-xxs'>
                {selected.map(r => (
                  <li key={r.offer.id} className='text-xs text-slate-700 tabular-nums'>
                    {tm('repeatSummaryRow', {
                      title: r.offer.title,
                      count: r.quantity === null ? 0 : clampQuantity(r.quantity),
                      until: r.until === '00:00' ? tm('midnight') : r.until,
                    })}
                  </li>
                ))}
              </ul>
              <p className='text-xs font-semibold text-slate-900 mt-xs'>
                {tm('repeatSummaryTotal', { count: totalBags })}
              </p>
            </>
          )}
        </section>

        {dayChanged && (
          <div role='alert' className='rounded-lg border border-amber-200 bg-amber-50 p-sm'>
            <p className='text-xs text-amber-800'>{tm('repeatDayChanged')}</p>
            <Button variant='outline' size='sm' className='mt-xs' onClick={onReload}>
              <RefreshCw aria-hidden='true' />
              {tm('repeatReload')}
            </Button>
          </div>
        )}

        {publishedCount > 0 && !running && (
          <p role='status' className='text-xs font-medium text-emerald-700'>
            {tm('repeatDone', { count: publishedCount })}
          </p>
        )}

        <DialogFooter className='gap-sm'>
          <Button variant='outline' onClick={close} disabled={running}>
            {tm('repeatClose')}
          </Button>
          <Button
            onClick={() => void publish()}
            disabled={running || dayChanged || targets.length === 0 || anyBlocked}
            aria-busy={running}
          >
            {running && <RefreshCw className='motion-safe:animate-spin' aria-hidden='true' />}
            {running
              ? tm('repeatPublishing')
              : isRetry
                ? tm('repeatRetry', { count: targets.length })
                : tm('repeatPublish', { count: targets.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface RepeatRowItemProps {
  row: RepeatRow;
  running: boolean;
  multiShop: boolean;
  priceLabel: string;
  onToggle: (selected: boolean) => void;
  onQuantity: (quantity: number | null) => void;
  onUntil: (until: string) => void;
  onEdit: () => void;
}

function RepeatRowItem({
  row,
  running,
  multiShop,
  priceLabel,
  onToggle,
  onQuantity,
  onUntil,
  onEdit,
}: RepeatRowItemProps) {
  const tm = useTranslations('dashboard.merchantOffers');
  const { offer, state } = row;
  const published = state.kind === 'published';
  const locked = published || running || !row.selectable;
  const pending = row.selected && !published;
  const needsTime =
    pending &&
    (untilTooSoon(row.until) || (state.kind === 'failed' && state.notSent === 'untilTooSoon'));
  const needsQuantity = pending && row.quantity === null;
  const reasonId = `repeat-reason-${offer.id}`;

  const reason =
    offer.repeatable === 'on_sale'
      ? tm('repeatOnSale')
      : offer.repeatable === 'collecting'
        ? tm('repeatCollecting')
        : offer.status === 'cancelled' && !published
          ? tm('repeatWasCancelled')
          : row.windowOpen && !published
            ? tm('repeatWindowOpen')
            : null;

  return (
    <li
      className={cn(
        'rounded-lg border p-sm',
        published ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200 bg-white',
        !row.selectable && 'opacity-60',
      )}
      data-testid={`repeat-row-${offer.id}`}
    >
      <div className='flex items-start gap-sm'>
        <input
          type='checkbox'
          className='mt-xxs h-4 w-4 accent-primary'
          checked={row.selected}
          disabled={locked}
          onChange={e => onToggle(e.target.checked)}
          aria-label={tm('repeatSelect', { title: offer.title })}
          {...(reason ? { 'aria-describedby': reasonId } : {})}
        />
        <div className='min-w-0 flex-1'>
          <div className='flex items-center justify-between gap-sm'>
            <p className='truncate text-sm font-semibold text-slate-900'>{offer.title}</p>
            <span className='shrink-0 text-xs font-semibold text-slate-700 tabular-nums'>
              {priceLabel}
            </span>
          </div>
          {multiShop && (
            <p className='truncate text-xs text-slate-500'>{offer.establishment.name}</p>
          )}
          {reason && (
            <p id={reasonId} className='text-xs text-slate-500'>
              {reason}
            </p>
          )}

          {row.selectable && !row.editedElsewhere && (
            <div className='mt-xs flex flex-wrap items-center gap-sm'>
              <label className='flex items-center gap-xs text-xs text-slate-600'>
                {tm('quantity')}
                <input
                  type='number'
                  min={REPEAT_MIN_QUANTITY}
                  max={REPEAT_MAX_QUANTITY}
                  value={row.quantity ?? ''}
                  disabled={locked}
                  aria-invalid={needsQuantity}
                  // Free while typing (it may be emptied to retype it); kept
                  // within bounds once the field is left, and again on send.
                  onChange={e => onQuantity(parseQuantity(e.target.value))}
                  onBlur={() => {
                    if (row.quantity !== null) onQuantity(clampQuantity(row.quantity));
                  }}
                  aria-label={tm('repeatQuantityLabel', { title: offer.title })}
                  className={cn(
                    'w-16 rounded-md border bg-white px-xs py-xxs text-xs tabular-nums disabled:bg-slate-50',
                    needsQuantity ? 'border-red-400' : 'border-slate-200',
                  )}
                />
              </label>
              <label className='flex items-center gap-xs text-xs text-slate-600'>
                {tm('repeatWindowToday')}
                <select
                  value={row.until}
                  disabled={locked}
                  aria-invalid={needsTime}
                  onChange={e => onUntil(e.target.value)}
                  aria-label={tm('repeatUntilLabel', { title: offer.title })}
                  className={cn(
                    'rounded-md border bg-white px-xs py-xxs text-xs disabled:bg-slate-50',
                    needsTime ? 'border-red-400' : 'border-slate-200',
                  )}
                >
                  {UNTIL_TIMES.map(time => (
                    <option key={time} value={time}>
                      {time === '00:00' ? tm('midnight') : time}
                    </option>
                  ))}
                </select>
              </label>
              {!published && (
                <button
                  type='button'
                  onClick={onEdit}
                  disabled={running}
                  className='ms-auto inline-flex items-center gap-xs rounded-md px-xs py-xxs text-xs font-semibold text-primary hover:bg-primary/10 disabled:opacity-40'
                  aria-label={tm('repeatEditLabel', { title: offer.title })}
                >
                  <PenLine className='h-3 w-3' aria-hidden='true' />
                  {tm('repeatEdit')}
                </button>
              )}
            </div>
          )}

          {needsQuantity && (
            <p className='mt-xs text-xs text-red-600'>{tm('repeatQuantityRequired')}</p>
          )}
          {needsTime && (
            <p className='mt-xs text-xs text-red-600'>
              {tm('repeatUntilTooSoon', { minutes: MIN_WINDOW_MINUTES })}
            </p>
          )}
          <RowStatus state={state} />
        </div>
      </div>
    </li>
  );
}

function RowStatus({ state }: { state: RowState }) {
  const tm = useTranslations('dashboard.merchantOffers');
  if (state.kind === 'published') {
    return (
      <p className='mt-xs inline-flex items-center gap-xs text-xs font-semibold text-emerald-700'>
        <Check className='h-3 w-3' aria-hidden='true' />
        {tm('repeatPublished')}
      </p>
    );
  }
  if (state.kind === 'publishing') {
    return <p className='mt-xs text-xs text-slate-500'>{tm('repeatPublishingRow')}</p>;
  }
  // A row not sent says why next to the field to change (quantity, closing time).
  if (state.kind === 'failed' && !state.notSent) {
    return (
      <div className='mt-xs'>
        <p className='inline-flex items-start gap-xs text-xs text-red-600'>
          <TriangleAlert className='h-3 w-3 mt-xxs shrink-0' aria-hidden='true' />
          <span>{state.failure?.message ?? tm('actionFailed')}</span>
        </p>
        <FailureReference reference={state.failure?.reference ?? null} />
      </div>
    );
  }
  return null;
}
