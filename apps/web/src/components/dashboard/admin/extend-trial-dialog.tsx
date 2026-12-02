'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CalendarClock, LoaderCircle } from 'lucide-react';
import { Button } from '@foodwaste/ui';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { ExtendTrialPayload } from '@/types/admin';
import { useFormat, MISSING_COUNT } from '@/lib/use-format';

interface ExtendTrialDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** ISO string of the current trialEndsAt, if any, shown for context. */
  currentTrialEndsAt?: string;
  isLoading?: boolean;
  onConfirm: (payload: ExtendTrialPayload) => void;
}

type Mode = 'days' | 'date';

const DAY_PRESETS = [7, 14, 30, 60, 90] as const;

function toDateInputValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const tz = d.getTimezoneOffset() * 60_000;
  return new Date(d.getTime() - tz).toISOString().slice(0, 10);
}

export function ExtendTrialDialog({
  open,
  onOpenChange,
  currentTrialEndsAt,
  isLoading,
  onConfirm,
}: ExtendTrialDialogProps) {
  const fmt = useFormat();
  const t = useTranslations('dashboard.admin.establishments.extendTrial');
  const [mode, setMode] = useState<Mode>('days');
  const [days, setDays] = useState<number>(30);
  const [dateValue, setDateValue] = useState<string>('');
  const [notes, setNotes] = useState('');

  /*
   * Reset the form each time the dialog opens, so a previous establishment's
   * values never carry over.
   *
   * Adjusted on the open transition during render: React re-runs with the reset
   * values before committing, so the stale entry is never painted. The effect
   * version showed it for one frame, which is the cascading render react-hooks
   * reports.
   */
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setMode('days');
      setDays(30);
      setNotes('');
      // Default to 30 days past the current end date, or 30 days from today.
      const base = currentTrialEndsAt ? new Date(currentTrialEndsAt) : new Date();
      base.setDate(base.getDate() + 30);
      setDateValue(toDateInputValue(base.toISOString()));
    }
  }

  function handleConfirm() {
    const payload: ExtendTrialPayload = { sendNotification: true };
    if (mode === 'days') {
      payload.extendByDays = days;
    } else if (dateValue) {
      const endOfDay = new Date(`${dateValue}T23:59:59.999Z`);
      payload.trialEndsAt = endOfDay.toISOString();
    }
    if (notes.trim()) {
      payload.adminNotes = notes.trim();
    }
    onConfirm(payload);
  }

  const isValid = mode === 'days' ? days >= 1 && days <= 365 : dateValue.length > 0;

  const currentLabel = fmt.date(currentTrialEndsAt) ?? MISSING_COUNT;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-w-md'>
        <DialogHeader>
          <div className='flex items-start gap-md'>
            <div className='mt-xxs shrink-0 rounded-full bg-indigo-100 p-1.5 text-indigo-600'>
              <CalendarClock className='size-4' />
            </div>
            <div>
              <DialogTitle className='text-base'>{t('title')}</DialogTitle>
              <DialogDescription className='mt-xs text-sm'>
                {t.rich('current', {
                  date: currentLabel,
                  strong: chunks => <span className='font-medium'>{chunks}</span>,
                })}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className='mt-md space-y-lg'>
          {/* Mode toggle */}
          <div className='flex gap-sm'>
            <button
              type='button'
              onClick={() => setMode('days')}
              className={cn(
                'flex-1 rounded-md border px-md py-1.5 text-xs font-medium transition-colors',
                mode === 'days'
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                  : 'border-border bg-background text-muted-foreground hover:bg-muted/50',
              )}
            >
              {t('byDays')}
            </button>
            <button
              type='button'
              onClick={() => setMode('date')}
              className={cn(
                'flex-1 rounded-md border px-md py-1.5 text-xs font-medium transition-colors',
                mode === 'date'
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                  : 'border-border bg-background text-muted-foreground hover:bg-muted/50',
              )}
            >
              {t('pickDate')}
            </button>
          </div>

          {mode === 'days' ? (
            <div className='space-y-sm'>
              <div className='flex flex-wrap gap-1.5'>
                {DAY_PRESETS.map(preset => (
                  <button
                    key={preset}
                    type='button'
                    onClick={() => setDays(preset)}
                    className={cn(
                      'rounded-md border px-2.5 py-xs text-xs font-medium transition-colors',
                      days === preset
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border text-muted-foreground hover:bg-muted/50',
                    )}
                  >
                    {t('preset', { days: preset })}
                  </button>
                ))}
              </div>
              <label className='block'>
                <span className='text-xs font-medium text-foreground'>
                  {t('customDays')}{' '}
                  <span className='text-muted-foreground'>{t('customDaysRange')}</span>
                </span>
                <input
                  type='number'
                  min={1}
                  max={365}
                  value={days}
                  onChange={e => setDays(Number(e.target.value) || 0)}
                  className='mt-xs w-full rounded-md border border-input bg-background px-md py-1.5 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
                />
              </label>
            </div>
          ) : (
            <label className='block'>
              <span className='text-xs font-medium text-foreground'>{t('newEndDate')}</span>
              <input
                type='date'
                value={dateValue}
                min={toDateInputValue(new Date().toISOString())}
                onChange={e => setDateValue(e.target.value)}
                className='mt-xs w-full rounded-md border border-input bg-background px-md py-1.5 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
              />
            </label>
          )}

          <label className='block'>
            <span className='text-xs font-medium text-foreground'>
              {t('notes')} <span className='text-muted-foreground'>{t('optional')}</span>
            </span>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={2}
              placeholder={t('notesPlaceholder')}
              className='mt-xs w-full resize-none rounded-md border border-input bg-background px-md py-sm text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
            />
          </label>
        </div>

        <div className='mt-lg flex justify-end gap-sm'>
          <Button
            variant='outline'
            size='sm'
            onClick={() => onOpenChange(false)}
            disabled={isLoading}
            className='h-7 px-md text-xs'
          >
            {t('cancel')}
          </Button>
          <Button
            size='sm'
            onClick={handleConfirm}
            disabled={isLoading || !isValid}
            className='px-md text-xs'
          >
            {isLoading ? (
              <>
                <LoaderCircle className='me-sm size-3.5 animate-spin' />
                {t('extending')}
              </>
            ) : (
              t('confirm')
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
