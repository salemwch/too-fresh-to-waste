'use client';

import { useId, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { LoaderCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@foodwaste/ui';

import { useAuth } from '@/hooks/use-auth';
import { useEndOtherSessions, useLogoutAll, useTerminateSession } from '@/hooks/use-settings';
import type { AccountPassword } from '@/lib/sign-in-provider';

import { ReauthStepFields, useReauthStep } from './reauth-step';

/** What is signed out: one other device, every other one, or every device (this one too). */
export type SignOutTarget =
  | { readonly kind: 'one'; readonly sessionId: string; readonly device: string }
  | { readonly kind: 'others' }
  | { readonly kind: 'all' };

/** How the form closed: done, or the device was already gone (the list says so). */
export type SignOutOutcome = 'done' | 'gone';

/** The same sign-out: the form that asked is the one to close. */
export function sameSignOutTarget(a: SignOutTarget | null, b: SignOutTarget): boolean {
  if (a === null || a.kind !== b.kind) return false;
  return a.kind !== 'one' || (b.kind === 'one' && a.sessionId === b.sessionId);
}

/**
 * Asks who it is before signing devices out (OWASP ASVS 4.0.3 3.3.4), inline,
 * for every account: the current password when the account has one, nothing
 * typed for a Google, Facebook or Apple account (a recent sign-in instead).
 * See `useReauthStep` for the rule.
 *
 * Signing every device out (`all`) ends this session too, so the page signs
 * out locally once it succeeds.
 */
export function ReauthSignOutForm({
  target,
  account,
  onClose,
}: {
  target: SignOutTarget;
  account: AccountPassword;
  /**
   * Closed by Cancel (`null`), by success, or because the device was already
   * gone; with the target it was for, so a caller closes only that form.
   */
  onClose: (target: SignOutTarget, outcome: SignOutOutcome | null) => void;
}) {
  const t = useTranslations('dashboard.settings.sessions');
  const tStep = useTranslations('dashboard.twoStep');
  const { logout } = useAuth();
  const terminate = useTerminateSession();
  const endOthers = useEndOtherSessions();
  const logoutAll = useLogoutAll();
  const step = useReauthStep('sign-out', account);
  const promptId = useId();

  const pending = terminate.isPending || endOthers.isPending || logoutAll.isPending;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const payload = step.begin();
    if (payload === null) return;
    try {
      if (target.kind === 'one') {
        await terminate.mutateAsync({ sessionId: target.sessionId, ...payload });
        toast.success(t('terminateSuccess'));
      } else if (target.kind === 'others') {
        const { endedCount } = await endOthers.mutateAsync(payload);
        toast.success(t('endOthersSuccess', { count: endedCount }));
      } else {
        await logoutAll.mutateAsync(payload);
        onClose(target, 'done');
        // This session ended with the others: sign out here and go to sign-in.
        logout();
        return;
      }
      onClose(target, 'done');
    } catch (error: unknown) {
      if (step.fail(error) === 'gone') onClose(target, 'gone');
    } finally {
      // The finished mutation, password and all, leaves the mutation cache
      // now (gcTime: 0), refused or not; its answer was read above.
      terminate.reset();
      endOthers.reset();
      logoutAll.reset();
    }
  }

  const prompt =
    target.kind === 'one'
      ? t('confirmOne', { device: target.device })
      : target.kind === 'others'
        ? t('confirmOthers')
        : t('confirmAll');

  return (
    <form
      onSubmit={handleSubmit}
      aria-labelledby={promptId}
      className='space-y-md rounded-xl border border-border bg-card p-lg'
      noValidate
    >
      <p id={promptId} className='text-sm text-foreground'>
        {prompt}
      </p>
      <ReauthStepFields step={step} recentSignInMessage={t('errors.recentSignInRequired')} />
      <div className='flex flex-wrap gap-sm'>
        <Button type='submit' disabled={pending} className='h-11 text-sm'>
          {pending && <LoaderCircle className='me-sm size-4 animate-spin' aria-hidden='true' />}
          {pending ? tStep('working') : t('signOut')}
        </Button>
        <Button
          type='button'
          variant='outline'
          disabled={pending}
          className='h-11 text-sm'
          onClick={() => onClose(target, null)}
        >
          {tStep('cancel')}
        </Button>
      </div>
    </form>
  );
}
