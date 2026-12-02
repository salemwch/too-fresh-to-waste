'use client';

import { useCallback, useEffect, useState, Suspense } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useLocale } from 'next-intl';
import { useAuth } from '@/hooks/use-auth';
import { Button, Input } from '@foodwaste/ui';
import { Link } from '@/i18n/routing';
import Image from 'next/image';
import { Mail, Lock, LoaderCircle } from 'lucide-react';
import { apiErrorCode } from '@foodwaste/shared';
import { loginErrorMessage } from '@/lib/login-error';
import { signedInDestination } from '@/lib/login-callback';
import { mfaChallengeOf } from '@/lib/mfa-challenge';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { MfaCodeForm } from '@/components/auth/mfa-code-form';
import { LoginNotice, readLoginNotice } from '@/components/auth/login-notice';
import { AuthSplitLayout } from '@/components/auth/auth-split-layout';
import { AuthFormError } from '@/components/auth/auth-form-error';
import {
  GOOGLE_BUTTON_SLOT_CLASS,
  isGoogleSignInConfigured,
} from '@/components/auth/google-sign-in-config';
import { PasswordVisibilityToggle } from '@/components/auth/password-visibility-toggle';
import { useFocusRequest } from '@/components/auth/use-focus-request';

const ERROR_ID = 'login-error';

/**
 * Loaded after the page: it reads the switches through React Query and loads
 * Google's button, none of which the password form needs to draw. Its place
 * is held while it loads when a client id is configured.
 */
const GoogleLogin = dynamic(
  () => import('@/components/auth/google-login').then(module => module.GoogleLogin),
  {
    ssr: false,
    loading: () =>
      isGoogleSignInConfigured() ? (
        <div className={GOOGLE_BUTTON_SLOT_CLASS} aria-hidden='true' />
      ) : null,
  },
);

/**
 * Why the user was sent here (AuthGuard, the email-verified page), if at all.
 *
 * The only part of the page that reads the URL while rendering. On a
 * prerendered route `useSearchParams` client-renders everything up to its
 * Suspense boundary, so it sits in a boundary of its own: when the whole page
 * read it, the server HTML was an empty fallback and the hero image, the LCP
 * element, was requested only after hydration (LCP 5.9 s, 2026-10-27).
 */
function UrlNotice({ hidden }: { hidden: boolean }) {
  const reason = readLoginNotice(useSearchParams().get('reason'));
  return reason && !hidden ? <LoginNotice reason={reason} /> : null;
}

export default function LoginPage() {
  const t = useTranslations('auth');
  const { login } = useAuth();
  const router = useRouter();
  const locale = useLocale();
  const focusRequest = useFocusRequest();
  const failureCopy = useFailureCopy();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loginError, setLoginError] = useState<FailureCopy | null>(null);
  /** The server refused this email and password, so both fields are marked invalid. */
  const [credentialsRejected, setCredentialsRejected] = useState(false);
  // Track only this form's own submission — not the global auth store's isLoading
  // (which starts true so AuthGuard skeletons work, but should not freeze the login form).
  const [isSubmitting, setIsSubmitting] = useState(false);
  /** The account has two-step verification on: the code step replaces the form. */
  const [mfaToken, setMfaToken] = useState<string | null>(null);

  /*
   * A success keeps the form submitting until the page unloads (below). If
   * Back then restores this page from the back/forward cache, it would come
   * back frozen in that state, so a restored page starts idle again, and on
   * the sign-in form: a code step restored that way holds a spent challenge.
   */
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setIsSubmitting(false);
      setMfaToken(null);
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoginError(null);
    setCredentialsRejected(false);
    setIsSubmitting(true);
    try {
      const result = await login({ email, password, rememberMe: false });
      const challenge = mfaChallengeOf(result);
      if (challenge !== null) {
        // No session yet: the code step asks for the code from the app.
        setIsSubmitting(false);
        setPassword('');
        setMfaToken(challenge);
        return;
      }
      // Hard navigation (not router.push) — guarantees cookies from
      // Set-Cookie are fully committed before the next page request
      // hits middleware. router.push() is an RSC fetch that races
      // with cookie processing → 401 on /auth/me.
      const destination = signedInDestination(result.user.role, locale);
      // Still submitting until the browser unloads the page: re-enabling the
      // form here let a second click send it again during the navigation.
      window.location.href = destination;
    } catch (error: unknown) {
      setIsSubmitting(false);
      const failure = loginErrorMessage(error);
      const message = 'text' in failure ? failure.text : t(failure.key);
      setLoginError({ message, reference: failureCopy(error, message).reference });
      setCredentialsRejected(apiErrorCode(error) === 'INVALID_CREDENTIALS');
      // Every failure here is the server's answer, so focus goes to the
      // message itself (the browser already handles an empty or malformed
      // field before submit).
      focusRequest(ERROR_ID);
    }
  }

  const invalidFieldProps = credentialsRejected
    ? ({ 'aria-invalid': true, 'aria-describedby': ERROR_ID } as const)
    : {};

  /** From the code step back to the sign-in form, with the reason when there is one. */
  const restartSignIn = useCallback(
    (reason?: FailureCopy) => {
      setMfaToken(null);
      setLoginError(reason ?? null);
      if (reason) focusRequest(ERROR_ID);
    },
    [focusRequest],
  );

  if (mfaToken !== null) {
    return (
      <AuthSplitLayout back={{ href: '/', label: t('goHome') }}>
        <MfaCodeForm mfaToken={mfaToken} onRestart={restartSignIn} />
      </AuthSplitLayout>
    );
  }

  return (
    <AuthSplitLayout back={{ href: '/', label: t('goHome') }}>
      {/* Title */}
      <div>
        <h2
          className='flex items-center gap-sm text-xl font-bold text-foreground sm:text-2xl lg:text-3xl'
          style={{ fontFamily: 'var(--font-serif)' }}
        >
          {t('loginPageTitle')}
          <Image
            src='/icons/Blue Bold Modern How to Get Verified Instagram Post.svg'
            alt={t('verifiedBadge')}
            width={22}
            height={22}
            className='h-3 w-3 shrink-0 sm:h-4 sm:w-4'
          />
        </h2>
      </div>

      {/* Form */}
      <form onSubmit={handleSubmit} className='space-y-lg sm:space-y-xl'>
        {/* Email */}
        <div className='space-y-sm'>
          <label htmlFor='email' className='text-sm font-medium text-muted-foreground'>
            {t('email')}
            <span className='text-destructive'>*</span>
          </label>
          <div className='relative'>
            <Mail
              className='pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground'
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
              disabled={isSubmitting}
              {...invalidFieldProps}
            />
          </div>
        </div>

        {/* Password */}
        <div className='space-y-sm'>
          <label htmlFor='password' className='text-sm font-medium text-muted-foreground'>
            {t('password')}
            <span className='text-destructive'>*</span>
          </label>
          <div className='relative'>
            <Lock
              className='pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground'
              aria-hidden='true'
            />
            <Input
              id='password'
              type={showPassword ? 'text' : 'password'}
              className='h-11 rounded-xl border-input bg-secondary/50 ps-3xl pe-6xl text-md md:text-base sm:h-12'
              value={password}
              onChange={e => setPassword(e.target.value)}
              required
              autoComplete='current-password'
              disabled={isSubmitting}
              {...invalidFieldProps}
            />
            <PasswordVisibilityToggle
              shown={showPassword}
              onToggle={() => setShowPassword(v => !v)}
              controls='password'
            />
          </div>
        </div>

        {/* Forgot password */}
        <div className='flex justify-end'>
          <Link
            href='/forgot-password'
            className='inline-flex min-h-6 items-center text-sm font-medium text-primary hover:text-primary/80'
          >
            {t('forgotPassword')}
          </Link>
        </div>

        {/* Inline error */}
        <Suspense fallback={null}>
          <UrlNotice hidden={Boolean(loginError)} />
        </Suspense>

        {loginError && (
          <AuthFormError
            id={ERROR_ID}
            message={loginError.message}
            reference={loginError.reference}
          />
        )}

        {/* Login button */}
        <Button
          type='submit'
          className='h-11 w-full rounded-xl text-sm font-semibold sm:h-12'
          disabled={isSubmitting}
        >
          {isSubmitting && <LoaderCircle className='me-sm h-4 w-4 animate-spin' />}
          {t('loginButton')}
        </Button>
      </form>

      <div className='space-y-lg sm:space-y-xl'>
        {/* Outside the form: Google's button is not part of the password submit. */}
        <GoogleLogin
          disabled={isSubmitting}
          onBusyChange={setIsSubmitting}
          onMfaChallenge={setMfaToken}
        />

        {/* Sign up food business */}
        <Button
          type='button'
          variant='outline'
          className='h-11 w-full rounded-xl text-sm font-semibold sm:h-12'
          onClick={() => router.push(`/${locale}/merchant-signup`)}
          disabled={isSubmitting}
        >
          {t('signUpBusiness')}
        </Button>
      </div>
    </AuthSplitLayout>
  );
}
