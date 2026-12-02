'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CircleAlert, CircleCheckBig, CircleX, LoaderCircle } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Button } from '@foodwaste/ui';
import { FailureReference } from '@/components/failure-reference';
import { useRouter } from '@/i18n/routing';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { subscriptionService } from '@/services/subscription.service';

/**
 * What the return from the payment provider shows:
 * - `success`: the API confirmed the payment (or there was nothing to verify);
 * - `notConfirmed`: the API answered that the payment did not go through;
 * - `checkFailed`: the check itself failed, so nothing is known. Never shown
 *   as success: a merchant told they are subscribed when they are not would
 *   find out only when publishing is refused.
 */
type Status = 'verifying' | 'success' | 'notConfirmed' | 'checkFailed';

export default function SubscriptionSuccessPage() {
  const t = useTranslations('subscription.result');
  const failureCopy = useFailureCopy();
  const searchParams = useSearchParams();
  const router = useRouter();
  const paymentRef = searchParams.get('payment_ref');

  /*
   * With no payment reference there is nothing to verify, so the page is
   * already in its final state - decided in the initialiser rather than by an
   * effect that sets it a commit later.
   */
  const [status, setStatus] = useState<Status>(paymentRef ? 'verifying' : 'success');
  const [failure, setFailure] = useState<FailureCopy | null>(null);
  /** Bumped by "Check again" to run the verification once more. */
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!paymentRef) return;
    let current = true;

    subscriptionService.verifyPayment(paymentRef).then(
      res => {
        if (current) setStatus(res.data.data.success ? 'success' : 'notConfirmed');
      },
      (error: unknown) => {
        if (!current) return;
        setFailure(failureCopy(error, t('verifyFailedBody')));
        setStatus('checkFailed');
      },
    );
    return () => {
      current = false;
    };
  }, [paymentRef, attempt, failureCopy, t]);

  const checkAgain = useCallback(() => {
    setFailure(null);
    setStatus('verifying');
    setAttempt(n => n + 1);
  }, []);
  const goToDashboard = useCallback(() => router.push('/merchant/dashboard'), [router]);

  if (status === 'verifying') {
    return (
      <div className='flex min-h-[60vh] flex-col items-center justify-center gap-lg'>
        <LoaderCircle className='size-10 animate-spin text-primary' />
        <p className='text-muted-foreground'>{t('verifying')}</p>
      </div>
    );
  }

  if (status === 'checkFailed') {
    return (
      <div className='flex min-h-[60vh] flex-col items-center justify-center gap-lg text-center'>
        <CircleAlert className='size-16 text-destructive' />
        <h1 className='text-2xl font-bold'>{t('verifyFailedTitle')}</h1>
        <div className='max-w-md space-y-xs'>
          <p className='text-muted-foreground'>{failure?.message ?? t('verifyFailedBody')}</p>
          <FailureReference reference={failure?.reference ?? null} />
        </div>
        <div className='mt-lg flex flex-wrap justify-center gap-md'>
          <Button onClick={checkAgain}>{t('checkAgain')}</Button>
          <Button variant='outline' onClick={goToDashboard}>
            {t('goToDashboard')}
          </Button>
        </div>
      </div>
    );
  }

  const confirmed = status === 'success';
  return (
    <div className='flex min-h-[60vh] flex-col items-center justify-center gap-lg text-center'>
      {confirmed ? (
        <CircleCheckBig className='size-16 text-green-600' />
      ) : (
        <CircleX className='size-16 text-destructive' />
      )}
      <h1 className='text-2xl font-bold'>
        {confirmed ? t('activatedTitle') : t('notConfirmedTitle')}
      </h1>
      <p className='max-w-md text-muted-foreground'>
        {confirmed ? t('activatedBody') : t('notConfirmedBody')}
      </p>
      <Button className='mt-lg' onClick={goToDashboard}>
        {t('goToDashboard')}
      </Button>
    </div>
  );
}
