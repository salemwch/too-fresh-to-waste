'use client';

import { useId, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Trash2 } from 'lucide-react';

import { ReauthStepFields, useReauthStep } from '@/components/dashboard/security/reauth-step';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useDeleteAccount } from '@/hooks/use-settings';
import type { AccountPassword } from '@/lib/sign-in-provider';

/**
 * Whether the typed text is the confirmation word: the word the label names in
 * the reader's language (DELETE, SUPPRIMER, حذف), spaces around it and Latin
 * case aside. It was always the English DELETE, while French and Arabic told
 * the reader to type their own word, so the button never enabled for them.
 */
function isConfirmWord(typed: string, word: string): boolean {
  return typed.trim().toUpperCase() === word.toUpperCase();
}

/**
 * Deleting the account: the word typed to confirm, then who it is (OWASP ASVS
 * 4.0.3 3.3.4), the same step as signing devices out (`useReauthStep`): the
 * current password for a password account, a recent sign-in for a Google,
 * Facebook or Apple one (whose linked password, if the server says it has
 * one, opens the field). A refusal deletes nothing: the dialog stays open
 * with the translated reason, the password emptied, the word kept.
 */
export function DeleteAccountDialog({ account }: { account: AccountPassword }) {
  const t = useTranslations('dashboard.settings');
  const deleteAccount = useDeleteAccount();
  const step = useReauthStep('delete-account', account);
  const confirmId = useId();
  const [open, setOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const confirmWord = t('security.deleteConfirmWord');
  const confirmed = isConfirmWord(confirmText, confirmWord);

  function changeOpen(next: boolean) {
    if (deleteAccount.isPending) return;
    setOpen(next);
    if (!next) {
      setConfirmText('');
      step.clear();
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (deleteAccount.isPending || !confirmed) return;
    const payload = step.begin();
    if (payload === null) return;
    try {
      await deleteAccount.mutateAsync(payload);
      window.location.href = '/';
    } catch (error: unknown) {
      step.fail(error);
    } finally {
      // The finished mutation, password and all, leaves the mutation cache now (gcTime: 0).
      deleteAccount.reset();
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button variant='destructive' size='sm'>
          <Trash2 className='size-4 me-sm' />
          {t('security.deleteAccount')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={handleSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>{t('security.deleteAccount')}</DialogTitle>
            <DialogDescription>{t('security.deleteWarning')}</DialogDescription>
          </DialogHeader>
          <div className='space-y-md py-lg'>
            <div className='space-y-sm'>
              <Label htmlFor={confirmId}>
                {t('security.deleteConfirm', { word: confirmWord })}
              </Label>
              <Input
                id={confirmId}
                value={confirmText}
                onChange={e => setConfirmText(e.target.value)}
                placeholder={confirmWord}
              />
            </div>
            <ReauthStepFields
              step={step}
              recentSignInMessage={t('security.deleteRecentSignInRequired')}
            />
          </div>
          <DialogFooter>
            <Button
              type='submit'
              variant='destructive'
              disabled={!confirmed || deleteAccount.isPending}
            >
              {deleteAccount.isPending ? t('security.deleting') : t('security.deleteAccount')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
