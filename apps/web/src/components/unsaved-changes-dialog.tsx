'use client';

import { useRef } from 'react';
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

interface UnsavedChangesDialogProps {
  open: boolean;
  /** What is lost, named in the question: "the notification rules". */
  what: string;
}

/**
 * The "Leave without saving …?" question. A chunk of its own, loaded by
 * UnsavedChangesGuard once a form turns dirty: Radix Dialog and the shared
 * Button are ~54 KB that a public form page (/companies, /parcless-bag,
 * accept-invitation) should not ship to every visitor for a prompt most never
 * see. Import it only through the guard.
 */
export default function UnsavedChangesDialog({ open, what }: UnsavedChangesDialogProps) {
  const t = useTranslations('common.unsavedChanges');
  const tCommon = useTranslations('common');
  const stayRef = useRef<HTMLButtonElement>(null);
  // Radix gives focus back to the dialog's trigger, and this one has none (a
  // navigation opens it), so focus fell to <body>. It goes back to what had it.
  const returnFocusRef = useRef<HTMLElement | null>(null);

  return (
    <Dialog open={open} onOpenChange={next => !next && unsavedChanges.cancel()}>
      <DialogContent
        closeLabel={tCommon('close')}
        onOpenAutoFocus={event => {
          event.preventDefault();
          const active = document.activeElement;
          returnFocusRef.current = active instanceof HTMLElement ? active : null;
          stayRef.current?.focus();
        }}
        onCloseAutoFocus={event => {
          // Radix's own step would focus the missing trigger. A node gone with
          // the page (the user chose to leave) ignores focus().
          event.preventDefault();
          returnFocusRef.current?.focus();
          returnFocusRef.current = null;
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
