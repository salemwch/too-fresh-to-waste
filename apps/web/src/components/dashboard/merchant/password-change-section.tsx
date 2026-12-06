'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { userService } from '@/services/user.service';
import { meetsPasswordPolicy, PASSWORD_MIN_LENGTH } from '@/lib/password-policy';
import { Input, Button, Label } from '@foodwaste/ui';
import { Lock, LoaderCircle, CircleAlert, CircleCheck } from 'lucide-react';
import { PasswordStrengthIndicator } from '@/components/auth/password-strength-indicator';
import { PasswordVisibilityToggle } from '@/components/auth/password-visibility-toggle';
import { SocialSignInNotice } from '@/components/dashboard/merchant/social-sign-in-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { useProfile } from '@/hooks/use-settings';
import { socialProviderOf } from '@/lib/sign-in-provider';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { FailureReference } from '@/components/failure-reference';

/**
 * The merchant's password change, on the security and profile pages.
 *
 * A social account has no password to change (the server refuses it), so it
 * gets the notice instead of the form. If the profile cannot be read, the form
 * shows: the server still refuses a social account, with its own message.
 */
export function PasswordChangeSection() {
  const { data: profile, isLoading } = useProfile();
  const provider = socialProviderOf(profile?.authProvider);
  if (isLoading) return <Skeleton className='h-[220px] w-full rounded-xl' />;
  if (provider) return <SocialSignInNotice provider={provider} />;
  return <PasswordChangeForm />;
}

function PasswordChangeForm() {
  const t = useTranslations('dashboard.merchantSecurity');
  const failureCopy = useFailureCopy();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<FailureCopy | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(false);

    if (!meetsPasswordPolicy(newPassword)) {
      setError({
        message: t('passwordRequirements', { min: PASSWORD_MIN_LENGTH }),
        reference: null,
      });
      return;
    }
    if (newPassword !== confirmPassword) {
      setError({ message: t('passwordMismatch'), reference: null });
      return;
    }

    setIsLoading(true);
    try {
      await userService.changePassword(currentPassword, newPassword);
      setSuccess(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(failureCopy(err, t('error')));
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className='space-y-md'>
      {/* Current Password */}
      <div className='space-y-xs'>
        <Label htmlFor='currentPassword' className='text-xs font-medium text-slate-700'>
          {t('currentPassword')}
        </Label>
        <div className='relative'>
          <Lock className='absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 pointer-events-none' />
          <Input
            id='currentPassword'
            type={showCurrent ? 'text' : 'password'}
            value={currentPassword}
            onChange={e => setCurrentPassword(e.target.value)}
            required
            disabled={isLoading}
            autoComplete='current-password'
            className='h-[36px] ps-4xl pe-5xl text-sm'
          />
          <PasswordVisibilityToggle
            shown={showCurrent}
            onToggle={() => setShowCurrent(v => !v)}
            controls='currentPassword'
          />
        </div>
      </div>

      {/* New Password */}
      <div className='space-y-xs'>
        <Label htmlFor='newPassword' className='text-xs font-medium text-slate-700'>
          {t('newPassword')}
        </Label>
        <div className='relative'>
          <Lock className='absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 pointer-events-none' />
          <Input
            id='newPassword'
            type={showNew ? 'text' : 'password'}
            value={newPassword}
            onChange={e => setNewPassword(e.target.value)}
            required
            disabled={isLoading}
            autoComplete='new-password'
            className='h-[36px] ps-4xl pe-5xl text-sm'
          />
          <PasswordVisibilityToggle
            shown={showNew}
            onToggle={() => setShowNew(v => !v)}
            controls='newPassword'
          />
        </div>
        <PasswordStrengthIndicator password={newPassword} />
      </div>

      {/* Confirm Password */}
      <div className='space-y-xs'>
        <Label htmlFor='confirmPassword' className='text-xs font-medium text-slate-700'>
          {t('confirmPassword')}
        </Label>
        <div className='relative'>
          <Lock className='absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 pointer-events-none' />
          <Input
            id='confirmPassword'
            type={showConfirm ? 'text' : 'password'}
            value={confirmPassword}
            onChange={e => setConfirmPassword(e.target.value)}
            required
            disabled={isLoading}
            autoComplete='new-password'
            className='h-[36px] ps-4xl pe-5xl text-sm'
          />
          <PasswordVisibilityToggle
            shown={showConfirm}
            onToggle={() => setShowConfirm(v => !v)}
            controls='confirmPassword'
          />
        </div>
      </div>

      {/* Feedback */}
      {error && (
        <div className='flex items-center gap-sm rounded-lg border border-destructive/30 bg-destructive/5 px-md py-sm text-xs text-destructive'>
          <CircleAlert className='h-3.5 w-3.5 shrink-0' />
          <div>
            <span>{error.message}</span>
            <FailureReference reference={error.reference} />
          </div>
        </div>
      )}
      {success && (
        <div className='flex items-center gap-sm rounded-lg border border-green-200 bg-green-50 px-md py-sm text-xs text-green-700'>
          <CircleCheck className='h-3.5 w-3.5 shrink-0' />
          <span>{t('success')}</span>
        </div>
      )}

      <Button type='submit' disabled={isLoading} className='mt-xs h-[36px] px-lg text-sm'>
        {isLoading && <LoaderCircle className='me-1.5 h-3.5 w-3.5 animate-spin' />}
        {isLoading ? t('updating') : t('updatePassword')}
      </Button>
    </form>
  );
}
