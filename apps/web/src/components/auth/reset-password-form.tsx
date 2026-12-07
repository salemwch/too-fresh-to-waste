'use client';

import { Suspense, useState, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { Lock, LoaderCircle, CircleCheck, CircleAlert, ArrowLeft } from 'lucide-react';
import { Button, Input } from '@foodwaste/ui';
import { Link, usePathname, useRouter } from '@/i18n/routing';
import { PasswordStrengthIndicator } from './password-strength-indicator';
import { apiErrorCode } from '@foodwaste/shared';
import { meetsPasswordPolicy, PASSWORD_MIN_LENGTH } from '@/lib/password-policy';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { authService } from '@/services/auth.service';
import { AuthSplitLayout } from './auth-split-layout';
import { AuthFormError } from './auth-form-error';
import { PasswordVisibilityToggle } from './password-visibility-toggle';
import { useFocusRequest } from './use-focus-request';

type PasswordField = 'password' | 'confirmPassword';

const FORM_ERROR_ID = 'reset-password-error';
const fieldErrorId = (field: PasswordField) => `${field}-error`;

const titleClass = 'text-xl font-bold text-foreground sm:text-2xl lg:text-3xl';
const inputClass =
  'h-11 rounded-xl border-input bg-secondary/50 ps-3xl pe-6xl text-md md:text-base sm:h-12';

/** The emailed link's token, read when the form is sent: only the submit needs its value. */
function resetTokenFromUrl(): string {
  return new URLSearchParams(window.location.search).get('token') ?? '';
}

/**
 * The form, or, when the URL carries no token, the invalid-link state: the
 * only part of the page that reads the URL while rendering. On a prerendered
 * route `useSearchParams` client-renders everything up to its Suspense
 * boundary; when the whole page sat inside it, the server sent two empty
 * panels and the hero image (the LCP element) was requested only after
 * hydration (web-performance finding 20). The server now sends the form,
 * which is what every emailed link (it always carries a token) shows.
 */
function ResetLinkGate({ form }: { form: ReactNode }) {
  const t = useTranslations('auth');
  if (useSearchParams().get('token')) return form;
  return (
    /* ── No token in the URL: nothing this form could do would work ── */
    <div className='flex flex-col items-center gap-lg py-2xl text-center'>
      <div className='flex h-14 w-14 items-center justify-center rounded-full bg-destructive/10'>
        <CircleAlert className='h-7 w-7 text-destructive' aria-hidden='true' />
      </div>
      <div>
        <h2 className={titleClass} style={{ fontFamily: 'var(--font-serif)' }}>
          {t('resetLinkInvalidTitle')}
        </h2>
        <p className='mt-sm text-sm text-muted-foreground'>{t('resetLinkInvalidMessage')}</p>
      </div>
      <Button asChild className='h-11 rounded-xl px-xl text-sm font-semibold'>
        <Link href='/forgot-password'>{t('requestNewResetLink')}</Link>
      </Button>
    </div>
  );
}

export function ResetPasswordForm() {
  const t = useTranslations('auth');
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const focusRequest = useFocusRequest();
  const failureCopy = useFailureCopy();

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  /** A rule one field broke: shown under that field, which is marked invalid and focused. */
  const [fieldError, setFieldError] = useState<{ field: PasswordField; message: string } | null>(
    null,
  );
  /** The server's refusal: shown above the button and focused. */
  const [formError, setFormError] = useState<(FailureCopy & { tokenRejected: boolean }) | null>(
    null,
  );

  /**
   * Every way back to sign in - the chevron at the top and the links in the
   * form and the success - is a full load that replaces this history entry:
   * Back from sign-in does not return to a reset link, and nothing of this
   * page's state survives into the next.
   */
  const backToLogin = () => window.location.replace(`/${locale}/login`);

  function failField(field: PasswordField, message: string) {
    setFieldError({ field, message });
    focusRequest(field);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFieldError(null);
    setFormError(null);

    // The same rule the server applies, so the form does not send what it
    // knows will be rejected.
    if (!meetsPasswordPolicy(password)) {
      failField('password', t('passwordRequirements', { min: PASSWORD_MIN_LENGTH }));
      return;
    }

    if (password !== confirmPassword) {
      failField('confirmPassword', t('passwordMismatch'));
      return;
    }

    setIsLoading(true);
    try {
      await authService.resetPassword({ token: resetTokenFromUrl(), newPassword: password });
      setIsSuccess(true);
      // The token is spent: out of the URL (and its history entry), so a
      // reload or a language switch, which keeps the query string, does not
      // show the form again for a link that no longer works. The success
      // stays on screen, checked before the missing token below.
      router.replace(pathname);
    } catch (err) {
      // By code. The old check read `message.type`, which the backend never
      // sent, so a reused password always got the generic error.
      const code = apiErrorCode(err);
      if (code === 'PASSWORD_REUSED') {
        failField('password', t('passwordReuseViolation'));
      } else {
        // An invalid link, a weak password: the backend's message is already
        // in the page's language and says which. A refused link also gets the
        // way out: a new one.
        setFormError({
          ...failureCopy(err, t('resetPasswordError')),
          tokenRejected: code === 'RESET_TOKEN_INVALID',
        });
        focusRequest(FORM_ERROR_ID);
      }
    } finally {
      setIsLoading(false);
    }
  }

  const describedBy = (field: PasswordField) =>
    fieldError?.field === field
      ? ({ 'aria-invalid': true, 'aria-describedby': fieldErrorId(field) } as const)
      : {};

  const fieldMessage = (field: PasswordField) =>
    fieldError?.field === field ? (
      <p
        id={fieldErrorId(field)}
        className='flex items-center gap-xs text-sm text-destructive'
        role='alert'
      >
        <CircleAlert className='h-4 w-4 shrink-0' aria-hidden='true' />
        {fieldError.message}
      </p>
    ) : null;

  const requestNewLink = (
    <Link
      href='/forgot-password'
      className='inline-flex min-h-6 items-center font-semibold text-primary underline underline-offset-2 hover:text-primary/80'
    >
      {t('requestNewResetLink')}
    </Link>
  );

  /** The form, drawn by the server too: every emailed link carries a token. */
  const form = (
    <>
      <div>
        <h2 className={titleClass} style={{ fontFamily: 'var(--font-serif)' }}>
          {t('resetPasswordTitle')}
        </h2>
        <p className='mt-xs text-sm text-muted-foreground'>{t('resetPasswordDescription')}</p>
      </div>

      <form onSubmit={handleSubmit} className='space-y-lg sm:space-y-xl'>
        {/* New password */}
        <div className='space-y-sm'>
          <label htmlFor='password' className='text-sm font-medium text-muted-foreground'>
            {t('newPassword')}
            <span className='text-destructive'>*</span>
          </label>
          <div className='relative'>
            <Lock
              className='absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground pointer-events-none'
              aria-hidden='true'
            />
            <Input
              id='password'
              type={showPassword ? 'text' : 'password'}
              className={inputClass}
              value={password}
              onChange={e => setPassword(e.target.value)}
              required
              disabled={isLoading}
              autoComplete='new-password'
              {...describedBy('password')}
            />
            <PasswordVisibilityToggle
              shown={showPassword}
              onToggle={() => setShowPassword(v => !v)}
              controls='password'
            />
          </div>
          <PasswordStrengthIndicator password={password} />
          {fieldMessage('password')}
        </div>

        {/* Confirm password */}
        <div className='space-y-sm'>
          <label htmlFor='confirmPassword' className='text-sm font-medium text-muted-foreground'>
            {t('confirmPassword')}
            <span className='text-destructive'>*</span>
          </label>
          <div className='relative'>
            <Lock
              className='absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground pointer-events-none'
              aria-hidden='true'
            />
            <Input
              id='confirmPassword'
              type={showConfirm ? 'text' : 'password'}
              className={inputClass}
              value={confirmPassword}
              onChange={e => setConfirmPassword(e.target.value)}
              required
              disabled={isLoading}
              autoComplete='new-password'
              {...describedBy('confirmPassword')}
            />
            <PasswordVisibilityToggle
              shown={showConfirm}
              onToggle={() => setShowConfirm(v => !v)}
              controls='confirmPassword'
            />
          </div>
          {fieldMessage('confirmPassword')}
        </div>

        {formError && (
          <AuthFormError
            id={FORM_ERROR_ID}
            message={formError.message}
            reference={formError.reference}
          >
            {formError.tokenRejected && requestNewLink}
          </AuthFormError>
        )}

        {/* Submit */}
        <Button
          type='submit'
          className='h-11 w-full rounded-xl text-sm font-semibold sm:h-12'
          disabled={isLoading}
        >
          {isLoading && <LoaderCircle className='me-sm h-4 w-4 animate-spin' />}
          {t('resetPasswordButton')}
        </Button>

        {/* Back to login */}
        <button
          type='button'
          onClick={backToLogin}
          className='flex min-h-6 w-full items-center justify-center gap-1.5 text-sm text-muted-foreground hover:text-foreground'
        >
          <ArrowLeft className='h-3.5 w-3.5 rtl:-scale-x-100' aria-hidden='true' />
          {t('backToLogin')}
        </button>
      </form>
    </>
  );

  return (
    <AuthSplitLayout back={{ href: '/login', label: t('backToLogin'), onNavigate: backToLogin }}>
      {isSuccess ? (
        /* ── Success state (first: by now the spent token has left the URL) ── */
        <div className='flex flex-col items-center gap-lg py-2xl text-center'>
          <div className='flex h-14 w-14 items-center justify-center rounded-full bg-primary/10'>
            <CircleCheck className='h-7 w-7 text-primary' aria-hidden='true' />
          </div>
          <div>
            <h2 className={titleClass} style={{ fontFamily: 'var(--font-serif)' }}>
              {t('resetPasswordTitle')}
            </h2>
            <p className='mt-sm text-sm text-muted-foreground'>{t('resetPasswordSuccess')}</p>
          </div>
          <button
            type='button'
            onClick={backToLogin}
            className='mt-sm flex min-h-6 items-center gap-1.5 text-sm font-medium text-primary hover:text-primary/80'
          >
            <ArrowLeft className='h-3.5 w-3.5 rtl:-scale-x-100' aria-hidden='true' />
            {t('backToLogin')}
          </button>
        </div>
      ) : (
        <Suspense fallback={form}>
          <ResetLinkGate form={form} />
        </Suspense>
      )}
    </AuthSplitLayout>
  );
}
