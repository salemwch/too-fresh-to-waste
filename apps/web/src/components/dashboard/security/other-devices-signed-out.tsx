'use client';

import { useTranslations } from 'next-intl';
import { LogOut } from 'lucide-react';

/**
 * Said once two-step was turned on or off and the server ended at least one
 * other session of the account (`otherSessions: 'ended'`; this one stays).
 * Never after new backup codes, which end nothing, nor when nothing ended.
 */
export function OtherDevicesSignedOut() {
  const t = useTranslations('dashboard.twoStep');
  return (
    <p role='status' className='flex items-start gap-xs text-sm text-muted-foreground'>
      <LogOut className='mt-xxs size-4 shrink-0' aria-hidden='true' />
      <span>{t('otherDevicesSignedOut')}</span>
    </p>
  );
}

/**
 * Said when turning two-step on or off ended every session, this one too
 * (`otherSessions: 'all-ended'`): the user must sign in again. With
 * `onSignInAgain`, it offers that through the usual sign-out.
 */
export function SignedOutEverywhere({ onSignInAgain }: { onSignInAgain?: () => void }) {
  const t = useTranslations('dashboard.twoStep');
  return (
    <div role='alert' className='flex items-start gap-xs text-sm text-foreground'>
      <LogOut className='mt-xxs size-4 shrink-0' aria-hidden='true' />
      <div className='space-y-xs'>
        <p>{t('signedOutEverywhere')}</p>
        {onSignInAgain && (
          <button
            type='button'
            onClick={onSignInAgain}
            className='min-h-11 font-medium underline underline-offset-2'
          >
            {t('signInAgain')}
          </button>
        )}
      </div>
    </div>
  );
}
