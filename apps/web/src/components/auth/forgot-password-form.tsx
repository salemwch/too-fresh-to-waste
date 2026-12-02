'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Mail, LoaderCircle, ArrowLeft, CircleCheck } from 'lucide-react';
import { Button, Input } from '@foodwaste/ui';
import { Link } from '@/i18n/routing';
import { isRateLimited } from '@/lib/http-failure';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { authService } from '@/services/auth.service';
import { AuthSplitLayout } from './auth-split-layout';
import { AuthFormError } from './auth-form-error';
import { useFocusRequest } from './use-focus-request';

const ERROR_ID = 'forgot-password-error';

export function ForgotPasswordForm() {
  const t = useTranslations('auth');
  const focusRequest = useFocusRequest();
  const failureCopy = useFailureCopy();

  const [email, setEmail] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [error, setError] = useState<FailureCopy | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setIsLoading(true);
    try {
      await authService.forgotPassword({ email });
      setIsSubmitted(true);
    } catch (err) {
      // The request itself failed (the answer is the same for every address,
      // so a failure is never about the email typed): focus the message. The
      // route is throttled, and a 429 says so in the words the verify-email
      // resend uses. Our own words on an account-recovery form, with the
      // server's reference.
      const message = isRateLimited(err) ? t('verifyResend.tooMany') : t('forgotPasswordError');
      setError({ message, reference: failureCopy(err, message).reference });
      focusRequest(ERROR_ID);
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <AuthSplitLayout back={{ href: '/login', label: t('backToLogin') }}>
      {isSubmitted ? (
        /* ── Success state ── */
        <div className='flex flex-col items-center gap-lg text-center py-2xl'>
          <div className='flex h-14 w-14 items-center justify-center rounded-full bg-primary/10'>
            <CircleCheck className='h-7 w-7 text-primary' aria-hidden='true' />
          </div>
          <div>
            <h2
              className='text-xl font-bold text-foreground sm:text-2xl lg:text-3xl'
              style={{ fontFamily: 'var(--font-serif)' }}
            >
              {t('checkEmail')}
            </h2>
            <p className='mt-sm text-sm text-muted-foreground'>{t('checkEmailDescription')}</p>
          </div>
          <Link
            href='/login'
            className='mt-sm flex min-h-6 items-center gap-1.5 text-sm font-medium text-primary hover:text-primary/80'
          >
            <ArrowLeft className='h-3.5 w-3.5 rtl:-scale-x-100' aria-hidden='true' />
            {t('backToLogin')}
          </Link>
        </div>
      ) : (
        /* ── Form state ── */
        <>
          <div>
            <h2
              className='text-xl font-bold text-foreground sm:text-2xl lg:text-3xl'
              style={{ fontFamily: 'var(--font-serif)' }}
            >
              {t('forgotPasswordTitle')}
            </h2>
            <p className='mt-xs text-sm text-muted-foreground'>{t('forgotPasswordDescription')}</p>
          </div>

          <form onSubmit={handleSubmit} className='space-y-lg sm:space-y-xl'>
            {/* Email */}
            <div className='space-y-sm'>
              <label htmlFor='email' className='text-sm font-medium text-muted-foreground'>
                {t('email')}
                <span className='text-destructive'>*</span>
              </label>
              <div className='relative'>
                <Mail
                  className='absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground pointer-events-none'
                  aria-hidden='true'
                />
                <Input
                  id='email'
                  type='email'
                  placeholder={t('emailPlaceholder')}
                  className='h-11 rounded-xl border-input bg-secondary/50 ps-3xl text-md md:text-base sm:h-12'
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  required
                  autoComplete='email'
                  disabled={isLoading}
                />
              </div>
            </div>

            {error && (
              <AuthFormError id={ERROR_ID} message={error.message} reference={error.reference} />
            )}

            {/* Submit */}
            <Button
              type='submit'
              className='h-11 w-full rounded-xl text-sm font-semibold sm:h-12'
              disabled={isLoading}
            >
              {isLoading && <LoaderCircle className='me-sm h-4 w-4 animate-spin' />}
              {t('sendResetLink')}
            </Button>

            {/* Back to login */}
            <Link
              href='/login'
              className='flex min-h-6 items-center justify-center gap-1.5 text-sm text-muted-foreground hover:text-foreground'
            >
              <ArrowLeft className='h-3.5 w-3.5 rtl:-scale-x-100' aria-hidden='true' />
              {t('backToLogin')}
            </Link>
          </form>
        </>
      )}
    </AuthSplitLayout>
  );
}
