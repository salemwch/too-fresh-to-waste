'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter } from '@/i18n/routing';
import { Building2, LoaderCircle, CircleCheck, CircleAlert, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { AuthFormError } from '@/components/auth/auth-form-error';
import { PasswordVisibilityToggle } from '@/components/auth/password-visibility-toggle';
import { useFocusRequest } from '@/components/auth/use-focus-request';
import { FailureReference } from '@/components/failure-reference';
import { UnsavedChangesGuard } from '@/components/unsaved-changes-guard';
import { isRetryableFailure } from '@/lib/http-failure';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import { meetsPasswordPolicy, PASSWORD_MIN_LENGTH } from '@/lib/password-policy';
import {
  organizationService,
  type InvitationVerifyResponse,
} from '@/services/organization.service';

/** `unavailable`: the invitation could not be checked (offline, 5xx, 429), which says nothing about it. */
type PageState = 'loading' | 'form' | 'success' | 'error' | 'unavailable';

const SUBMIT_ERROR_ID = 'accept-invitation-error';
const PASSWORD_HINT_ID = 'password-requirements';
const PASSWORD_ERROR_ID = 'password-error';

// ── Inner component (uses useSearchParams — must live inside Suspense) ────────
function AcceptInvitationInner() {
  const searchParams = useSearchParams();
  const token = searchParams.get('token');
  const router = useRouter();
  const pathname = usePathname();
  const t = useTranslations('auth');
  const tCommon = useTranslations('common');
  const failureCopy = useFailureCopy();
  const focusRequest = useFocusRequest();

  /*
   * A missing token is decided here, not by an effect. There is nothing to
   * fetch, so the page is already in its final state and the loading spinner
   * that the effect version painted for one frame was never going to resolve.
   * The effect below now only does the async verification.
   */
  const [state, setState] = useState<PageState>(token ? 'loading' : 'error');
  /** Bumped by "Retry" to check the invitation again. */
  const [attempt, setAttempt] = useState(0);
  const [invitation, setInvitation] = useState<InvitationVerifyResponse | null>(null);
  /**
   * Why the invitation itself cannot be used (replaces the form), or, when it
   * could not be checked, only the reference of that failure.
   */
  const [error, setError] = useState<FailureCopy>(() => ({
    message: token ? '' : t('acceptInvitation.missingToken'),
    reference: null,
  }));
  /** Why this submit failed: shown in the form, which keeps every value typed. */
  const [submitError, setSubmitError] = useState<FailureCopy | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [phoneNumber, setPhoneNumber] = useState('');
  /** Inline, so a too-weak password keeps the form (and the invitation) on screen. */
  const [passwordError, setPasswordError] = useState('');

  useEffect(() => {
    if (!token) return;

    organizationService
      .verifyInvitation(token)
      .then(res => {
        setInvitation(res.data.data);
        setState('form');
      })
      .catch((err: unknown) => {
        setError(failureCopy(err, t('acceptInvitation.invalid')));
        // Offline, the server failing or the throttle: nothing is known about
        // the invitation, so calling it invalid would send the user to ask
        // for a new one they do not need. That page keeps its own words.
        setState(isRetryableFailure(err) ? 'unavailable' : 'error');
      });
  }, [token, t, failureCopy, attempt]);

  const retry = () => {
    setState('loading');
    setAttempt(n => n + 1);
  };

  /*
   * The form holds the page while anything is typed (DESIGN.md §15.6): a
   * language switch or a link asks first. It lets go while the submit is
   * on its way and for good once the account exists; a failed submit holds
   * again, the values still there.
   */
  const dirty = Boolean(firstName || lastName || password || phoneNumber);
  const holdsUnsaved = state === 'form' && dirty && !submitting;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setSubmitError(null);

    // The server's rule: it rejected 8-11 characters while this form allowed them.
    if (!meetsPasswordPolicy(password)) {
      setPasswordError(t('passwordRequirements', { min: PASSWORD_MIN_LENGTH }));
      focusRequest('password');
      return;
    }
    setPasswordError('');

    setSubmitting(true);
    try {
      await organizationService.acceptInvitation({
        token,
        firstName,
        lastName,
        password,
        ...(phoneNumber ? { phoneNumber } : {}),
      });
      setState('success');
      // The token is spent: out of the URL and its history entry, so a
      // reload or a language switch (which keeps the query string) does not
      // check it again and call the invitation invalid. The success stays:
      // the page stays mounted.
      router.replace(pathname);
    } catch (err: unknown) {
      // Kept in the form, with every value the user typed (DESIGN.md §15.1).
      setSubmitError(failureCopy(err, t('acceptInvitation.failed')));
      focusRequest(SUBMIT_ERROR_ID);
    } finally {
      setSubmitting(false);
    }
  };

  // ── Loading ────────────────────────────────────────────────────────────────
  if (state === 'loading') {
    return (
      <div className='flex justify-center py-4xl' aria-busy='true'>
        <LoaderCircle className='size-8 animate-spin text-primary' aria-hidden='true' />
      </div>
    );
  }

  // ── Could not check: retry ─────────────────────────────────────────────────
  if (state === 'unavailable') {
    return (
      <Card>
        <CardContent className='flex flex-col items-center py-6xl gap-md text-center'>
          <CircleAlert className='size-12 text-muted-foreground' aria-hidden='true' />
          <h1 className='text-lg font-semibold'>{t('acceptInvitation.unavailableTitle')}</h1>
          <p className='text-sm text-muted-foreground'>{t('acceptInvitation.unavailable')}</p>
          <FailureReference reference={error.reference} />
          <Button onClick={retry}>
            <RotateCw className='size-4 me-sm' aria-hidden='true' />
            {tCommon('retry')}
          </Button>
        </CardContent>
      </Card>
    );
  }

  // ── Error ──────────────────────────────────────────────────────────────────
  if (state === 'error') {
    return (
      <Card>
        <CardContent className='flex flex-col items-center py-6xl gap-md text-center'>
          <CircleAlert className='size-12 text-destructive' aria-hidden='true' />
          <h1 className='text-lg font-semibold'>{t('acceptInvitation.errorTitle')}</h1>
          <p className='text-sm text-muted-foreground'>{error.message}</p>
          <FailureReference reference={error.reference} />
          <Button variant='outline' onClick={() => router.push('/login')}>
            {t('acceptInvitation.goToLogin')}
          </Button>
        </CardContent>
      </Card>
    );
  }

  // ── Success ────────────────────────────────────────────────────────────────
  if (state === 'success') {
    return (
      <Card>
        <CardContent className='flex flex-col items-center py-6xl gap-md text-center'>
          <CircleCheck className='size-12 text-success' aria-hidden='true' />
          <h1 className='text-lg font-semibold'>{t('acceptInvitation.successTitle')}</h1>
          <p className='text-sm text-muted-foreground'>{t('acceptInvitation.successBody')}</p>
          <Button onClick={() => router.push('/login')}>{t('acceptInvitation.goToLogin')}</Button>
        </CardContent>
      </Card>
    );
  }

  // ── Form ───────────────────────────────────────────────────────────────────
  return (
    <Card>
      <UnsavedChangesGuard when={holdsUnsaved} what={t('acceptInvitation.unsavedWhat')} />
      <CardHeader className='text-center'>
        <div className='mx-auto mb-md size-12 rounded-full bg-primary/10 flex items-center justify-center'>
          <Building2 className='size-6 text-primary' aria-hidden='true' />
        </div>
        <h1 className='text-xl font-semibold leading-tight'>
          {t('acceptInvitation.joinTitle', { organization: invitation?.organizationName ?? '' })}
        </h1>
        <p className='text-sm text-muted-foreground mt-xs'>
          {t.rich('acceptInvitation.invitedTo', {
            establishment: invitation?.establishmentName ?? '',
            b: chunks => <strong>{chunks}</strong>,
          })}
        </p>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className='space-y-lg'>
          <div className='grid grid-cols-1 gap-md sm:grid-cols-2'>
            <div className='space-y-xs'>
              <label htmlFor='firstName' className='text-sm font-medium'>
                {t('firstName')}
              </label>
              <Input
                id='firstName'
                type='text'
                value={firstName}
                onChange={e => setFirstName(e.target.value)}
                className='h-11'
                required
                minLength={2}
                autoComplete='given-name'
              />
            </div>
            <div className='space-y-xs'>
              <label htmlFor='lastName' className='text-sm font-medium'>
                {t('lastName')}
              </label>
              <Input
                id='lastName'
                type='text'
                value={lastName}
                onChange={e => setLastName(e.target.value)}
                className='h-11'
                required
                minLength={2}
                autoComplete='family-name'
              />
            </div>
          </div>

          <div className='space-y-xs'>
            <label htmlFor='password' className='text-sm font-medium'>
              {t('password')}
            </label>
            <div className='relative'>
              <Input
                id='password'
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={e => setPassword(e.target.value)}
                className='h-11 pe-3xl'
                required
                minLength={PASSWORD_MIN_LENGTH}
                aria-invalid={passwordError !== ''}
                aria-describedby={passwordError ? PASSWORD_ERROR_ID : PASSWORD_HINT_ID}
                autoComplete='new-password'
              />
              <PasswordVisibilityToggle
                shown={showPassword}
                onToggle={() => setShowPassword(v => !v)}
                controls='password'
              />
            </div>
            {/* The rule as a hint until a submit breaks it; then announced as the error. */}
            {passwordError ? (
              <p
                id={PASSWORD_ERROR_ID}
                role='alert'
                className='flex items-center gap-xs text-sm text-destructive'
              >
                <CircleAlert className='size-4 shrink-0' aria-hidden='true' />
                {passwordError}
              </p>
            ) : (
              <p id={PASSWORD_HINT_ID} className='text-sm text-muted-foreground'>
                {t('passwordRequirements', { min: PASSWORD_MIN_LENGTH })}
              </p>
            )}
          </div>

          <div className='space-y-xs'>
            <label htmlFor='phoneNumber' className='text-sm font-medium'>
              {t('phone')}{' '}
              <span className='text-muted-foreground font-normal'>
                {t('acceptInvitation.optional')}
              </span>
            </label>
            <Input
              id='phoneNumber'
              type='tel'
              inputMode='tel'
              value={phoneNumber}
              onChange={e => setPhoneNumber(e.target.value)}
              className='h-11'
              placeholder={t('phonePlaceholder')}
              autoComplete='tel'
            />
          </div>

          {submitError && (
            <AuthFormError
              id={SUBMIT_ERROR_ID}
              message={submitError.message}
              reference={submitError.reference}
            />
          )}

          <Button type='submit' className='w-full' disabled={submitting}>
            {submitting && <LoaderCircle className='size-4 me-sm animate-spin' />}
            {t('acceptInvitation.submit')}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

// ── Fallback shown while useSearchParams resolves ─────────────────────────────
function AcceptInvitationFallback() {
  return (
    <div className='flex justify-center py-4xl' aria-busy='true'>
      <LoaderCircle className='size-8 animate-spin text-primary' aria-hidden='true' />
    </div>
  );
}

// ── Page export ───────────────────────────────────────────────────────────────
export default function AcceptInvitationPage() {
  return (
    <Suspense fallback={<AcceptInvitationFallback />}>
      <AcceptInvitationInner />
    </Suspense>
  );
}
