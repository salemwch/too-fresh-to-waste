'use client';

import { useCallback, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { apiErrorCode } from '@foodwaste/shared';

import { AuthFormError } from '@/components/auth/auth-form-error';
import { GoogleSignInButton } from '@/components/auth/google-sign-in-button';
import { isGoogleSignInConfigured } from '@/components/auth/google-sign-in-config';
import { useFocusRequest } from '@/components/auth/use-focus-request';
import { useGoogleSignInOpen } from '@/hooks/use-feature-flags';
import { Link } from '@/i18n/routing';
import { signedInDestination } from '@/lib/login-callback';
import { loginErrorMessage } from '@/lib/login-error';
import { mfaChallengeOf } from '@/lib/mfa-challenge';
import { announceSession } from '@/lib/session-channel';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { authService } from '@/services/auth.service';

const ERROR_ID = 'google-login-error';

/**
 * "Continue with Google" on the login page, for accounts that sign in with
 * Google (a merchant who signed up with it has no password).
 *
 * Sign-in only: the API refuses to create an account here
 * (`GOOGLE_ACCOUNT_NOT_FOUND`), so a business owner who never signed up is
 * sent to the merchant sign-up instead of ending up with a customer account
 * that would then block that Google address from it.
 *
 * Hidden while `FEATURE_GOOGLE_SIGN_IN` is off or no client id is configured.
 */
export function GoogleLogin({
  disabled,
  onBusyChange,
  onMfaChallenge,
}: {
  /** The password form is being sent. */
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  /** The account has two-step verification on: the page asks for the code. */
  onMfaChallenge: (mfaToken: string) => void;
}) {
  const t = useTranslations('auth');
  const locale = useLocale();
  const open = useGoogleSignInOpen();
  const focusRequest = useFocusRequest();
  const failureCopy = useFailureCopy();
  const [error, setError] = useState<{
    text: string;
    reference: string | null;
    noAccount: boolean;
  } | null>(null);
  // A credential is good for one request (its nonce is spent), so every failed
  // attempt draws a new button, which asks for a new nonce.
  const [buttonKey, setButtonKey] = useState(0);

  const handleCredential = useCallback(
    async (idToken: string) => {
      setError(null);
      onBusyChange(true);
      try {
        const response = await authService.googleSignIn({ idToken, signInOnly: true });
        // Two-step verification: no session until the code is checked.
        const mfaToken = mfaChallengeOf(response.data.data);
        if (mfaToken !== null) {
          onBusyChange(false);
          onMfaChallenge(mfaToken);
          return;
        }
        // Other tabs share the new cookies: they check the session again.
        announceSession({ type: 'started' });
        // Hard navigation, as for the password: the cookies are committed
        // before the next request; still busy until the page unloads.
        window.location.href = signedInDestination(response.data.data.user.role, locale);
      } catch (failure: unknown) {
        onBusyChange(false);
        setButtonKey(key => key + 1);
        const message = loginErrorMessage(failure);
        const text = 'text' in message ? message.text : t(message.key);
        setError({
          text,
          reference: failureCopy(failure, text).reference,
          noAccount: apiErrorCode(failure) === 'GOOGLE_ACCOUNT_NOT_FOUND',
        });
        focusRequest(ERROR_ID);
      }
    },
    [failureCopy, focusRequest, locale, onBusyChange, onMfaChallenge, t],
  );

  if (!open || !isGoogleSignInConfigured()) return null;

  return (
    <div className='space-y-md'>
      {error && (
        <AuthFormError id={ERROR_ID} message={error.text} reference={error.reference}>
          {error.noAccount && (
            <Link href='/merchant-signup' className='font-medium underline underline-offset-2'>
              {t('signUpBusiness')}
            </Link>
          )}
        </AuthFormError>
      )}
      <div
        className={disabled ? 'pointer-events-none opacity-60' : undefined}
        aria-disabled={disabled}
      >
        <GoogleSignInButton key={buttonKey} onCredential={handleCredential} />
      </div>
    </div>
  );
}
