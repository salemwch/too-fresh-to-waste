'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CircleAlert, KeyRound, LoaderCircle } from 'lucide-react';
import { Button, Input } from '@foodwaste/ui';
import { readApiError } from '@foodwaste/shared';

import { AuthFormError } from '@/components/auth/auth-form-error';
import { useFocusRequest } from '@/components/auth/use-focus-request';
import { responseStatus } from '@/lib/http-failure';
import { signedInDestination } from '@/lib/login-callback';
import { announceSession } from '@/lib/session-channel';
import { authService } from '@/services/auth.service';

const FIELD_ID = 'mfa-code';
const FIELD_ERROR_ID = 'mfa-code-error';
const FORM_ERROR_ID = 'mfa-form-error';

/** What the API accepts: six digits from the app, or one of the eight-character backup codes. */
const APP_CODE = /^\d{6}$/;
const BACKUP_CODE = /^[A-Z0-9]{8}$/;

/** Spaces and dashes are how codes are often copied; backup codes are upper case. */
function normalise(value: string, backup: boolean): string {
  const compact = value.replace(/[\s-]/g, '');
  return backup ? compact.toUpperCase() : compact;
}

/**
 * The second step of a sign-in (password or Google) for an account with
 * two-step verification on. The session cookies are set only when the API
 * accepts the code (`POST /auth/mfa/verify`); until then nothing is signed in.
 *
 * A wrong code keeps the challenge, so the user tries again. An expired, used
 * or locked challenge cannot be retried and sends the user back to sign in
 * with the API's reason (`onRestart`).
 */
export function MfaCodeForm({
  mfaToken,
  onRestart,
}: {
  mfaToken: string;
  /** Back to the sign-in form, with the message to show there, if any. */
  onRestart: (message?: string) => void;
}) {
  const t = useTranslations('auth');
  const locale = useLocale();
  const focusRequest = useFocusRequest();
  const fieldRef = useRef<HTMLInputElement>(null);
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [formError, setFormError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // The step replaces the form the user was typing in, so the field takes focus.
  useEffect(() => {
    fieldRef.current?.focus();
  }, [backup]);

  const formatError = useCallback(
    (value: string): string => {
      const normalised = normalise(value, backup);
      if ((backup ? BACKUP_CODE : APP_CODE).test(normalised)) return '';
      return backup ? t('mfaBackupFormat') : t('mfaCodeFormat');
    },
    [backup, t],
  );

  const handleChange = (value: string) => {
    setCode(value);
    // Re-validated on change only once the field has shown an error (DESIGN.md §15.1).
    if (fieldError) setFieldError(formatError(value));
  };

  const handleBlur = () => {
    if (code !== '') setFieldError(formatError(code));
  };

  const toggleBackup = () => {
    setBackup(value => !value);
    setCode('');
    setFieldError('');
    setFormError('');
  };

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (isSubmitting) return;
    const invalid = formatError(code);
    if (invalid) {
      setFieldError(invalid);
      focusRequest(FIELD_ID);
      return;
    }
    setFieldError('');
    setFormError('');
    setIsSubmitting(true);
    try {
      const response = await authService.verifyMfa({ mfaToken, code: normalise(code, backup) });
      // Other tabs share the new cookies: they check the session again.
      announceSession({ type: 'started' });
      // Hard navigation, as for every sign-in: the cookies are committed before
      // the next request; still submitting until the page unloads.
      window.location.href = signedInDestination(response.data.data.user.role, locale);
    } catch (error: unknown) {
      setIsSubmitting(false);
      const status = responseStatus(error);
      // The API answers in the page's language; a 5xx message is raw outside production.
      const body = (error as { response?: { data?: unknown } } | null)?.response?.data;
      const info = readApiError(body);
      const serverMessage = status !== undefined && status < 500 ? (info.message ?? null) : null;
      if (info.code === 'VERIFICATION_SESSION_EXPIRED') {
        onRestart(serverMessage ?? t('mfaExpired'));
        return;
      }
      if (info.code === 'VERIFICATION_CODE_INVALID') {
        setFieldError(serverMessage ?? t('mfaCodeWrong'));
        focusRequest(FIELD_ID);
        return;
      }
      setFormError(serverMessage ?? (status === undefined ? t('networkError') : t('mfaFailed')));
      focusRequest(FORM_ERROR_ID);
    }
  }

  const label = backup ? t('mfaBackupLabel') : t('mfaCodeLabel');

  return (
    <div className='space-y-lg sm:space-y-xl'>
      <div>
        <h2
          className='flex items-center gap-sm text-xl font-bold text-foreground sm:text-2xl lg:text-3xl'
          style={{ fontFamily: 'var(--font-serif)' }}
        >
          <KeyRound className='h-5 w-5 shrink-0 text-primary' aria-hidden='true' />
          {t('mfaTitle')}
        </h2>
        <p className='mt-xs text-sm text-muted-foreground sm:text-base'>
          {backup ? t('mfaBackupDescription') : t('mfaDescription')}
        </p>
      </div>

      <form onSubmit={handleSubmit} className='space-y-lg' noValidate>
        <div className='space-y-sm'>
          <label htmlFor={FIELD_ID} className='text-sm font-medium text-muted-foreground'>
            {label}
            <span className='text-destructive'>*</span>
          </label>
          <Input
            ref={fieldRef}
            id={FIELD_ID}
            name='code'
            value={code}
            onChange={event => handleChange(event.target.value)}
            onBlur={handleBlur}
            inputMode={backup ? 'text' : 'numeric'}
            autoComplete='one-time-code'
            autoCapitalize={backup ? 'characters' : 'off'}
            spellCheck={false}
            maxLength={backup ? 12 : 9}
            dir='ltr'
            required
            disabled={isSubmitting}
            className='h-11 rounded-xl border-input bg-secondary/50 text-center font-mono text-md tracking-widest sm:h-12'
            {...(fieldError
              ? ({ 'aria-invalid': true, 'aria-describedby': FIELD_ERROR_ID } as const)
              : {})}
          />
          {/* The line is reserved, so the layout does not move when an error appears. */}
          <p
            id={FIELD_ERROR_ID}
            className='flex min-h-5 items-start gap-xs text-sm text-destructive'
            aria-live='polite'
          >
            {fieldError && (
              <>
                <CircleAlert className='mt-xxs h-4 w-4 shrink-0' aria-hidden='true' />
                {fieldError}
              </>
            )}
          </p>
        </div>

        {formError && <AuthFormError id={FORM_ERROR_ID} message={formError} />}

        <Button
          type='submit'
          className='h-11 w-full rounded-xl text-sm font-semibold sm:h-12'
          disabled={isSubmitting}
        >
          {isSubmitting && (
            <LoaderCircle className='me-sm h-4 w-4 animate-spin' aria-hidden='true' />
          )}
          {t('mfaVerify')}
        </Button>
      </form>

      <div className='flex flex-col items-center gap-sm'>
        <button
          type='button'
          onClick={toggleBackup}
          disabled={isSubmitting}
          className='inline-flex min-h-6 items-center text-sm font-medium text-primary hover:text-primary/80 disabled:opacity-60'
        >
          {backup ? t('mfaUseApp') : t('mfaUseBackup')}
        </button>
        <button
          type='button'
          onClick={() => onRestart()}
          disabled={isSubmitting}
          className='inline-flex min-h-6 items-center text-sm font-medium text-muted-foreground hover:text-foreground disabled:opacity-60'
        >
          {t('mfaBackToLogin')}
        </button>
      </div>
    </div>
  );
}
