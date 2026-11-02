'use client';

import { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@foodwaste/ui';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { unsavedChanges } from '@/lib/unsaved-changes';

/** Holds the page's guard while `dirty` (DESIGN.md §15.6); returns this holder's id. */
function useUnsavedChanges(dirty: boolean): string {
  const id = useId();
  useEffect(() => {
    if (!dirty) return undefined;
    unsavedChanges.hold(id);
    return () => unsavedChanges.release(id);
  }, [dirty, id]);
  return id;
}

interface UnsavedChangesGuardProps {
  /** The form would lose work if the page changed. */
  when: boolean;
  /** What is lost, named in the question: "the notification rules". */
  what: string;
}

/**
 * Holds the page while `when`, and asks "Leave without saving …?" when a link
 * or a router call would leave it. Only the latest form to hold shows the
 * prompt, so two dirty forms on a page never stack two dialogs.
 */
export function UnsavedChangesGuard({ when, what }: UnsavedChangesGuardProps) {
  const t = useTranslations('common.unsavedChanges');
  const tCommon = useTranslations('common');
  const id = useUnsavedChanges(when);
  const state = useSyncExternalStore(
    unsavedChanges.subscribe,
    unsavedChanges.getSnapshot,
    unsavedChanges.getServerSnapshot,
  );
  const stayRef = useRef<HTMLButtonElement>(null);
  const open = when && state.pending && state.top === id;

  return (
    <Dialog open={open} onOpenChange={next => !next && unsavedChanges.cancel()}>
      <DialogContent
        closeLabel={tCommon('close')}
        onOpenAutoFocus={event => {
          event.preventDefault();
          stayRef.current?.focus();
        }}
      >
        <DialogHeader className='pe-lg'>
          <DialogTitle className='text-base'>{t('leaveTitle', { what })}</DialogTitle>
          <DialogDescription className='text-sm'>{t('description')}</DialogDescription>
        </DialogHeader>
        <DialogFooter className='gap-sm'>
          <Button ref={stayRef} variant='outline' onClick={() => unsavedChanges.cancel()}>
            {t('stay')}
          </Button>
          <Button variant='destructive' onClick={() => unsavedChanges.confirm()}>
            {t('leave')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
