'use client';

import { useCallback, useEffect, useState } from 'react';
import { CircleAlert, CircleCheck, LoaderCircle, MailCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@foodwaste/ui';

import { Link } from '@/i18n/routing';
import { authService } from '@/services/auth.service';
import { FailureReference } from '@/components/failure-reference';
import { useFailureCopy } from '@/lib/use-failure-copy';

const RESEND_COOLDOWN_SECONDS = 60;

/** Replaces the form after an email sign-up: the account waits for its email to be confirmed. */
export function CheckInbox({ email }: { email: string }) {
  const t = useTranslations('merchantSignup');
  const [isResending, setIsResending] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const failureCopy = useFailureCopy();
  // A failed resend keeps this page's own words (the address is not confirmed
  // or denied either way) and shows only the server's reference.
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
    reference: string | null;
  } | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown(prev => prev - 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const handleResend = useCallback(async () => {
    if (cooldown > 0 || isResending) return;
    setIsResending(true);
    setFeedback(null);
    try {
      await authService.resendVerification(email);
      setFeedback({ type: 'success', text: t('resendSuccess'), reference: null });
      setCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (error) {
      setFeedback({
        type: 'error',
        text: t('errorGeneric'),
        reference: failureCopy(error, '').reference,
      });
    } finally {
      setIsResending(false);
    }
  }, [cooldown, email, isResending, failureCopy, t]);

  return (
    <div className='flex flex-col items-center text-center space-y-xl'>
      <div className='flex h-20 w-20 items-center justify-center rounded-full bg-green-100'>
        <MailCheck className='h-10 w-10 text-green-600' />
      </div>
      <div className='space-y-sm'>
        <h2
          className='text-xl font-bold text-black sm:text-2xl lg:text-3xl'
          style={{ fontFamily: 'var(--font-serif)' }}
        >
          {t('checkInboxTitle')}
        </h2>
        <p className='text-sm leading-relaxed text-muted-foreground sm:text-base'>
          {t('checkInboxDescription', { email })}
        </p>
      </div>
      <p className='text-xs text-muted-foreground sm:text-sm'>{t('checkSpamHint')}</p>
      <Button
        variant='outline'
        className='w-full h-11 rounded-xl text-sm font-semibold sm:h-12'
        onClick={handleResend}
        disabled={isResending || cooldown > 0}
      >
        {isResending && <LoaderCircle className='me-sm h-4 w-4 animate-spin' />}
        {cooldown > 0 ? t('resendCooldown', { seconds: cooldown }) : t('resendEmail')}
      </Button>
      {feedback && (
        <div
          className={`flex w-full items-center gap-sm rounded-lg border px-md py-2.5 text-sm ${
            feedback.type === 'success'
              ? 'border-green-200 bg-green-50 text-green-700'
              : 'border-destructive/30 bg-destructive/5 text-destructive'
          }`}
        >
          {feedback.type === 'success' ? (
            <CircleCheck className='h-4 w-4 shrink-0' />
          ) : (
            <CircleAlert className='h-4 w-4 shrink-0' />
          )}
          <div>
            <span>{feedback.text}</span>
            <FailureReference reference={feedback.reference} />
          </div>
        </div>
      )}
      <Link href='/login' className='text-sm font-medium text-primary hover:text-primary/80'>
        {t('loginLink')}
      </Link>
    </div>
  );
}
