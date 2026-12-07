'use client';

import { useEffect, useState, useRef, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { LoaderCircle, CircleCheck, CircleX } from 'lucide-react';
import { Button, Input } from '@foodwaste/ui';
import { Link, usePathname, useRouter } from '@/i18n/routing';
import { isRateLimited } from '@/lib/http-failure';
import { mobileAppLink } from '@/lib/mobile-app-link';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { authService } from '@/services/auth.service';
import { UserRole } from '@foodwaste/shared';
import { AuthSplitLayout } from '@/components/auth/auth-split-layout';
import { AuthFormError } from '@/components/auth/auth-form-error';
import { useFocusRequest } from '@/components/auth/use-focus-request';
import { FailureReference } from '@/components/failure-reference';

type VerifyState = 'loading' | 'success-merchant' | 'success-consumer' | 'error';
type ResendState = 'idle' | 'sending' | 'sent' | 'throttled' | 'failed';

const RESEND_RESULT_ID = 'resend-verification-result';

/**
 * A failed or expired link is not a dead end: ask for the address and send a
 * new one. The page never knows the email (the link carries only a token), so
 * it always asks.
 *
 * `POST /auth/resend-verification` answers the same whether or not an account
 * is waiting, so the confirmation is neutral and says nothing about the
 * address. The route is throttled; a 429 gets its own translated message.
 */
function ResendVerification() {
  const t = useTranslations('auth');
  const focusRequest = useFocusRequest();
  const failureCopy = useFailureCopy();
  const [email, setEmail] = useState('');
  const [resend, setResend] = useState<ResendState>('idle');
  /** The refused resend's reference; the words stay this form's own (no account is named). */
  const [resendReference, setResendReference] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setResend('sending');
    try {
      await authService.resendVerification(email);
      setResend('sent');
    } catch (err) {
      setResendReference(failureCopy(err, '').reference);
      setResend(isRateLimited(err) ? 'throttled' : 'failed');
    }
    focusRequest(RESEND_RESULT_ID);
  }

  if (resend === 'sent') {
    return (
      <p
        id={RESEND_RESULT_ID}
        role='status'
        tabIndex={-1}
        className='w-full rounded-lg border border-border bg-muted/40 px-md py-sm text-start text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring'
      >
        {t('verifyResend.sent')}
      </p>
    );
  }

  return (
    <form onSubmit={handleSubmit} className='w-full space-y-md text-start'>
      <div className='space-y-sm'>
        <label htmlFor='resend-email' className='text-sm font-medium text-muted-foreground'>
          {t('verifyResend.prompt')}
        </label>
        <Input
          id='resend-email'
          type='email'
          required
          autoComplete='email'
          placeholder={t('emailPlaceholder')}
          value={email}
          onChange={e => setEmail(e.target.value)}
          disabled={resend === 'sending'}
          className='h-11 rounded-xl border-input bg-secondary/50 text-md md:text-base'
        />
      </div>
      {(resend === 'throttled' || resend === 'failed') && (
        <AuthFormError
          id={RESEND_RESULT_ID}
          message={resend === 'throttled' ? t('verifyResend.tooMany') : t('verifyResend.failed')}
          reference={resendReference}
        />
      )}
      <Button
        type='submit'
        className='h-11 w-full rounded-xl text-sm font-semibold'
        disabled={resend === 'sending'}
      >
        {resend === 'sending' && <LoaderCircle className='me-sm h-4 w-4 animate-spin' />}
        {t('verifyResend.button')}
      </Button>
    </form>
  );
}

/**
 * The link being checked: what every emailed link (it always carries a
 * token) shows first, so it is also what the server sends before the token
 * has been read.
 */
function VerifyingState() {
  const t = useTranslations('auth');
  return (
    <div className='flex flex-col items-center gap-lg text-center' aria-busy='true'>
      <LoaderCircle className='h-12 w-12 animate-spin text-primary' aria-hidden='true' />
      <h2 className='text-2xl font-semibold text-foreground'>{t('verifyEmailTitle')}</h2>
    </div>
  );
}

/** The outcome of the link: the only part of the page that reads the URL. */
function VerifyEmailOutcome() {
  const t = useTranslations('auth');
  const locale = useLocale();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const token = searchParams.get('token') ?? '';

  /*
   * The emailed link carries a token and nothing else; the page posts it. A
   * link with no token cannot be verified at all, which the initialiser
   * decides rather than an effect correcting the state one commit later (that
   * correction flashed the loading spinner before an outcome already known).
   */
  const initialErrorMessage = token ? '' : t('verifyEmailMissingToken');
  const initialState: VerifyState = initialErrorMessage ? 'error' : 'loading';
  const failureCopy = useFailureCopy();

  const [state, setState] = useState<VerifyState>(initialState);
  const [failure, setFailure] = useState<FailureCopy>(() => ({
    message: initialErrorMessage,
    reference: null,
  }));
  const calledRef = useRef(false);
  const appRedirectAttempted = useRef(false);

  useEffect(() => {
    if (calledRef.current) return;

    // The missing-token outcome is resolved in the initialiser above; this
    // effect exists only for the POST verification.
    if (!token) return;

    calledRef.current = true;

    async function verify() {
      try {
        const response = await authService.verifyEmail({ token });
        const data = response.data.data;

        const userRole = data.user?.role;
        const isMerchant = userRole === UserRole.MERCHANT || userRole === UserRole.ADMIN;

        if (isMerchant) {
          setState('success-merchant');
        } else {
          setState('success-consumer');
        }
      } catch (err) {
        setState('error');
        setFailure(failureCopy(err, t('verifyEmailFailedMessage')));
      }
    }

    verify();
  }, [token, t, failureCopy]);

  // On mobile browsers: try to open the app after successful consumer verification.
  // If the app is installed, the custom scheme redirect opens it; otherwise nothing happens.
  useEffect(() => {
    if (state !== 'success-consumer' || appRedirectAttempted.current) return;
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (!isMobile) return;

    appRedirectAttempted.current = true;
    window.location.href = mobileAppLink('verify-email?status=success');
  }, [state]);

  /*
   * A success spends the link: the token is consumed, so it leaves the URL,
   * replacing the history entry so Back does not bring it back either, and a
   * reload or a language switch (which keeps the query string) no longer
   * posts a spent token. The outcome stays on screen: the page stays
   * mounted, and `calledRef` / `appRedirectAttempted` hold. A failure keeps
   * its URL. A reload after this shows the "link incomplete" state with the
   * resend form, not a false failure of a link that worked.
   */
  const succeeded = state === 'success-consumer' || state === 'success-merchant';
  const urlCarriesLink = Boolean(token);
  useEffect(() => {
    if (succeeded && urlCarriesLink) router.replace(pathname);
  }, [succeeded, urlCarriesLink, router, pathname]);

  return (
    <>
      {state === 'loading' && <VerifyingState />}

      {state === 'success-consumer' && (
        <div className='flex flex-col items-center gap-lg text-center'>
          <div className='flex h-20 w-20 items-center justify-center rounded-full bg-green-100'>
            <CircleCheck className='h-10 w-10 text-green-600' aria-hidden='true' />
          </div>
          <h2 className='text-2xl font-semibold text-foreground'>{t('verifyEmailSuccessTitle')}</h2>
          <p className='text-base leading-relaxed text-muted-foreground'>
            {t('verifyEmailConsumerMessage')}
          </p>
          <a
            href={`/${locale}`}
            className='mt-lg inline-flex h-11 items-center justify-center rounded-lg bg-primary px-4xl text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90'
          >
            {t('verifyEmailGoToHome')}
          </a>
        </div>
      )}

      {state === 'success-merchant' && (
        <div className='flex flex-col items-center gap-lg text-center'>
          <div className='flex h-20 w-20 items-center justify-center rounded-full bg-green-100'>
            <CircleCheck className='h-10 w-10 text-green-600' aria-hidden='true' />
          </div>
          <h2 className='text-2xl font-semibold text-foreground'>{t('verifyEmailSuccessTitle')}</h2>
          <p className='text-base leading-relaxed text-muted-foreground'>
            {t('verifyEmailMerchantMessage')}
          </p>
          <a
            href={`/${locale}/merchant/dashboard`}
            className='mt-lg inline-flex h-11 items-center justify-center rounded-lg bg-primary px-4xl text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90'
          >
            {t('verifyEmailGoToDashboard')}
          </a>
        </div>
      )}

      {state === 'error' && (
        <div className='flex flex-col items-center gap-lg text-center'>
          <div className='flex h-20 w-20 items-center justify-center rounded-full bg-red-100'>
            <CircleX className='h-10 w-10 text-red-600' aria-hidden='true' />
          </div>
          <h2 className='text-2xl font-semibold text-foreground'>{t('verifyEmailFailedTitle')}</h2>
          <p className='text-base leading-relaxed text-muted-foreground'>
            {failure.message || t('verifyEmailFailedMessage')}
          </p>
          <FailureReference reference={failure.reference} />
          <ResendVerification />
          <Link
            href='/login'
            className='inline-flex min-h-11 items-center justify-center text-sm font-medium text-primary hover:text-primary/80'
          >
            {t('verifyEmailFailedBackToLogin')}
          </Link>
        </div>
      )}
    </>
  );
}

/*
 * The layout, the hero (the LCP element) and the way home do not depend on
 * the link, so they are in the server HTML. On a prerendered route
 * `useSearchParams` client-renders everything up to its Suspense boundary:
 * when the whole page sat inside it, the server sent two empty panels and the
 * hero was requested only after hydration (web-performance finding 20).
 */
export default function VerifyEmailPage() {
  const t = useTranslations('auth');
  return (
    <AuthSplitLayout back={{ href: '/', label: t('goHome') }}>
      <Suspense fallback={<VerifyingState />}>
        <VerifyEmailOutcome />
      </Suspense>
    </AuthSplitLayout>
  );
}
