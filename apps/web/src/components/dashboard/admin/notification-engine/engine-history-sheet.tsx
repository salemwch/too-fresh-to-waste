'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, RotateCcw } from 'lucide-react';
import { Button, Input, Label } from '@foodwaste/ui';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';

import { AdminErrorState } from '@/components/dashboard/admin/admin-error-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useEngineHistory, useRollbackEngineSettings } from '@/hooks/use-notification-engine';
import { actionErrorToast } from '@/lib/action-error-toast';
import { apiFieldErrors, isStaleVersion } from '@/lib/notification-engine';
import { toastRefusalNotice } from '@/lib/failure-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat } from '@/lib/use-format';

const restoreError = actionErrorToast('engine-settings-restore');

interface EngineHistorySheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The version in force: the base of a restore, and the one row with no Restore. */
  currentVersion: number;
  /** A restore replaced the settings; any draft on the page is now stale. */
  onRestored: () => void;
}

/** Saved versions, newest first; restoring one saves a copy of it as the newest. */
export function EngineHistorySheet({
  open,
  onOpenChange,
  currentVersion,
  onRestored,
}: EngineHistorySheetProps) {
  const t = useTranslations('adminNotifications.engine.history');
  const fmt = useFormat();
  const reasonId = useId();
  const history = useEngineHistory(open);
  const rollback = useRollbackEngineSettings();
  const failureCopy = useFailureCopy();
  // A failed refresh keeps the list and its own words; a failed first load says the server's.
  const historyFailure = history.isError
    ? failureCopy(history.error, t('loadError.description'))
    : null;
  const [restoring, setRestoring] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [attempted, setAttempted] = useState(false);
  /** The server's translated refusals of the last restore (today's wording checks, for one). */
  const [refusals, setRefusals] = useState<readonly string[]>([]);

  const close = () => {
    setRestoring(null);
    setReason('');
    setAttempted(false);
    setRefusals([]);
  };

  const confirm = (version: number) => {
    setAttempted(true);
    if (reason.trim() === '') return;
    setRefusals([]);
    rollback.mutate(
      { version, baseVersion: currentVersion, reason: reason.trim() },
      {
        onSuccess: result => {
          restoreError.clear();
          close();
          onRestored();
          toast.success(
            version === 0
              ? t('restoredDefaults', { version: result.version })
              : t('restored', { from: version, version: result.version }),
          );
        },
        onError: error => {
          const { message, reference } = failureCopy(error, t('restoreFailed'));
          if (isStaleVersion(error)) {
            restoreError.clear();
            close();
            // The page's own words for a newer version; the reference still goes with them.
            toastRefusalNotice(t('staleVersion'), reference);
            return;
          }
          const fieldErrors = Object.values(apiFieldErrors(error));
          if (fieldErrors.length > 0) {
            // Shown on the row being restored; a toast would be the only record of why.
            restoreError.clear();
            setRefusals(fieldErrors);
            return;
          }
          restoreError.show(message, reference);
        },
      },
    );
  };

  const versions = history.data?.versions ?? [];
  // Version 0 is the code defaults; it is never stored, so it is offered at the end.
  const showDefaults = history.data !== undefined && currentVersion > 0;

  return (
    <Sheet
      open={open}
      onOpenChange={next => (next ? onOpenChange(true) : (close(), onOpenChange(false)))}
    >
      <SheetContent className='w-full overflow-y-auto sm:max-w-md'>
        <SheetTitle className='text-base font-semibold'>{t('title')}</SheetTitle>
        <SheetDescription className='text-xs text-muted-foreground'>
          {t('subtitle')}
        </SheetDescription>

        <div className='mt-xl space-y-md' aria-busy={history.isFetching}>
          {history.isPending &&
            [0, 1, 2].map(i => <Skeleton key={i} className='h-16 rounded-lg' />)}

          {historyFailure && (
            // With a list already loaded, a failed refresh keeps it and says so in place.
            <AdminErrorState
              title={history.data ? t('refreshError.title') : t('loadError.title')}
              description={history.data ? t('refreshError.description') : historyFailure.message}
              reference={historyFailure.reference}
              retryLabel={t('loadError.retry')}
              onRetry={() => void history.refetch()}
            />
          )}

          {history.data !== undefined && versions.length === 0 && (
            <p className='py-lg text-center text-xs text-muted-foreground'>{t('empty')}</p>
          )}

          {[
            ...versions.map(v => ({
              version: v.version,
              date: fmt.dateTime(v.createdAt),
              reason: v.reason,
              restoredFrom: v.restoredFrom,
            })),
            ...(showDefaults
              ? [{ version: 0, date: null, reason: t('defaults'), restoredFrom: null }]
              : []),
          ].map(row => {
            const isCurrent = row.version === currentVersion;
            const isRestoring = restoring === row.version;
            const reasonMissing = attempted && reason.trim() === '';
            return (
              <div key={row.version} className='rounded-lg border border-border/60 p-md'>
                <div className='flex items-start justify-between gap-md'>
                  <div className='min-w-0'>
                    <p className='text-sm font-semibold'>
                      {t('version', { version: row.version })}
                      {isCurrent && (
                        <span className='ms-sm text-xs font-medium text-primary'>
                          {t('current')}
                        </span>
                      )}
                    </p>
                    {row.date && <p className='text-xs text-muted-foreground'>{row.date}</p>}
                    {row.reason && <p className='mt-xs break-words text-xs'>{row.reason}</p>}
                    {row.restoredFrom !== null && (
                      <p className='text-xs text-muted-foreground'>
                        {row.restoredFrom === 0
                          ? t('restoredFromDefaults')
                          : t('restoredFrom', { version: row.restoredFrom })}
                      </p>
                    )}
                  </div>
                  {!isCurrent && !isRestoring && (
                    <Button
                      variant='ghost'
                      size='sm'
                      className='shrink-0 text-xs'
                      onClick={() => {
                        setRestoring(row.version);
                        setReason('');
                        setAttempted(false);
                        setRefusals([]);
                      }}
                    >
                      <RotateCcw className='me-1.5 size-3.5' aria-hidden='true' />
                      {t('restore')}
                    </Button>
                  )}
                </div>
                {isRestoring && (
                  <div className='mt-md space-y-xs border-t border-border/40 pt-md'>
                    <Label htmlFor={reasonId} className='text-xs font-medium'>
                      {t('reason')}
                    </Label>
                    <Input
                      id={reasonId}
                      value={reason}
                      maxLength={500}
                      onChange={e => setReason(e.target.value)}
                      aria-describedby={`${reasonId}-error`}
                      aria-invalid={reasonMissing}
                    />
                    <p id={`${reasonId}-error`} className='min-h-4 text-xs text-error' role='alert'>
                      {reasonMissing ? t('reasonRequired') : ''}
                    </p>
                    {refusals.length > 0 && (
                      <div className='text-xs text-error' role='alert'>
                        <p className='font-medium'>{t('restoreRefused')}</p>
                        <ul className='space-y-xxs'>
                          {refusals.map(message => (
                            <li key={message}>{message}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div className='flex justify-end gap-sm'>
                      <Button
                        variant='outline'
                        size='sm'
                        onClick={close}
                        disabled={rollback.isPending}
                      >
                        {t('cancel')}
                      </Button>
                      <Button
                        size='sm'
                        onClick={() => confirm(row.version)}
                        disabled={rollback.isPending}
                      >
                        {rollback.isPending && (
                          <Loader2 className='me-1.5 size-3.5 animate-spin' aria-hidden='true' />
                        )}
                        {t('confirm', { version: currentVersion + 1 })}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </SheetContent>
    </Sheet>
  );
}
