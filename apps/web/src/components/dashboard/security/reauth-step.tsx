'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CircleAlert } from 'lucide-react';
import {
  ACCOUNT_DELETION_ERROR_CODES,
  SESSION_SIGN_OUT_ERROR_CODES,
  apiErrorCode,
  type AccountDeletionErrorCode,
  type SessionSignOutErrorCode,
} from '@foodwaste/shared';

import { FailureReference } from '@/components/failure-reference';
import { useAuth } from '@/hooks/use-auth';
import { isRateLimited } from '@/lib/http-failure';
import { useFailureCopy, type FailureCopy } from '@/lib/use-failure-copy';
import type { AccountPassword } from '@/lib/sign-in-provider';
import type { ReauthenticationPayload } from '@/types/settings';

import { CurrentPasswordField } from './current-password-field';
import { SignInAgainButton } from './other-devices-signed-out';

/**
 * Asking who it is again before an action that cannot be taken back (OWASP
 * ASVS 4.0.3 3.3.4): signing other devices out, signing every device out,
 * deleting the account. One behaviour for all of them, and the same as the
 * phone's:
 *
 * - a password account (and one stored with no provider, which the server
 *   reads as local) gets the current-password field;
 * - a Google, Facebook or Apple account gets no field, and needs a recent
 *   sign-in; a CURRENT_PASSWORD_INCORRECT reply means it also linked a
 *   password, and opens the field;
 * - a sign-in too old is offered "sign in again".
 *
 * The password lives in the caller's component state only and is emptied
 * when a try starts, whatever its answer.
 */

/** What a refusal means here. */
export type ReauthOutcome =
  'password-incorrect' | 'recent-sign-in' | 'gone' | 'locked' | 'too-many-attempts' | 'generic';

/**
 * Each code a route that re-authenticates refuses with, per route family.
 * Typed over the shared lists, so a code added to either fails this app's
 * type-check until it is placed here.
 */
const SIGN_OUT_REFUSALS = {
  SESSION_NOT_FOUND: 'gone',
  CURRENT_PASSWORD_INCORRECT: 'password-incorrect',
  RECENT_SIGN_IN_REQUIRED: 'recent-sign-in',
  REAUTH_TEMPORARILY_LOCKED: 'locked',
} as const satisfies Record<SessionSignOutErrorCode, ReauthOutcome>;

const ACCOUNT_DELETION_REFUSALS = {
  CURRENT_PASSWORD_INCORRECT: 'password-incorrect',
  RECENT_SIGN_IN_REQUIRED: 'recent-sign-in',
  REAUTH_TEMPORARILY_LOCKED: 'locked',
} as const satisfies Record<AccountDeletionErrorCode, ReauthOutcome>;

/** Which routes the step guards: signing devices out, or deleting the account. */
export type ReauthAction = 'sign-out' | 'delete-account';

function knownRefusal(action: ReauthAction, code: string | undefined): ReauthOutcome | undefined {
  if (action === 'sign-out') {
    const known = SESSION_SIGN_OUT_ERROR_CODES.find(listed => listed === code);
    return known === undefined ? undefined : SIGN_OUT_REFUSALS[known];
  }
  const known = ACCOUNT_DELETION_ERROR_CODES.find(listed => listed === code);
  return known === undefined ? undefined : ACCOUNT_DELETION_REFUSALS[known];
}

/**
 * What a failed re-authenticated request means. A 429 without a known code
 * (the route's throttle) is "too many attempts", read by status; no answer,
 * a 5xx or an unknown code is generic.
 */
function reauthOutcomeOf(action: ReauthAction, error: unknown): ReauthOutcome {
  const known = knownRefusal(action, apiErrorCode(error));
  if (known !== undefined) return known;
  if (isRateLimited(error)) return 'too-many-attempts';
  return 'generic';
}

type FormError = 'recent-sign-in' | 'locked' | 'too-many-attempts' | 'generic';

/** The state of one re-authentication step: the field, its error, the form's error. */
export function useReauthStep(action: ReauthAction, account: AccountPassword) {
  const t = useTranslations('dashboard.reauth');
  const tStep = useTranslations('dashboard.twoStep');
  const failureCopy = useFailureCopy();
  const passwordId = useId();
  const [password, setPassword] = useState('');
  /** The server said a social account also has a password. */
  const [linkedPassword, setLinkedPassword] = useState(false);
  const [fieldError, setFieldError] = useState('');
  const [formError, setFormError] = useState<FormError | null>(null);
  /**
   * The refusal above the buttons as the server put it: its reference always,
   * and its words for a `generic` refusal (the known ones keep this step's own).
   */
  const [formFailure, setFormFailure] = useState<FailureCopy | null>(null);

  const fieldShown = account !== 'social' || linkedPassword;
  // Only a certain password blocks an empty try: an account stored with no
  // provider may have none, and the server then reads its sign-in time.
  const passwordCertain = account === 'password' || linkedPassword;

  const focusField = () =>
    requestAnimationFrame(() => document.getElementById(passwordId)?.focus());

  /**
   * The body to send, or `null` when the password is certain and empty (said
   * under the field, nothing sent). Empties the password and the last errors.
   */
  function begin(): ReauthenticationPayload | null {
    if (passwordCertain && password === '') {
      setFieldError(tStep('passwordRequired'));
      focusField();
      return null;
    }
    const payload: ReauthenticationPayload = password === '' ? {} : { currentPassword: password };
    setPassword('');
    setFieldError('');
    setFormError(null);
    setFormFailure(null);
    return payload;
  }

  /** Places a refusal: under the field, or above the buttons. Returns what it meant. */
  function fail(error: unknown): ReauthOutcome {
    const outcome = reauthOutcomeOf(action, error);
    switch (outcome) {
      case 'password-incorrect':
        if (fieldShown) {
          setFieldError(tStep('errors.currentPasswordIncorrect'));
        } else {
          setLinkedPassword(true);
          setFieldError(t('passwordNeeded'));
        }
        focusField();
        break;
      case 'gone':
        break;
      default:
        setFormError(outcome);
        setFormFailure(failureCopy(error, t('errors.generic')));
    }
    return outcome;
  }

  /** Back to the start: nothing typed, nothing said, the field as the account has it. */
  function clear() {
    setPassword('');
    setLinkedPassword(false);
    setFieldError('');
    setFormError(null);
    setFormFailure(null);
  }

  return {
    begin,
    fail,
    clear,
    field: {
      id: passwordId,
      shown: fieldShown,
      value: password,
      onChange: (value: string) => {
        setPassword(value);
        setFieldError('');
      },
      // An unread profile cannot say: the field is optional, with the hint.
      required: account !== 'unknown' || linkedPassword,
      error: fieldError,
    },
    formError,
    formFailure,
  };
}

export type ReauthStepState = ReturnType<typeof useReauthStep>;

/**
 * The step's field (when shown) and its refusal above the buttons, with
 * "sign in again" for a sign-in too old. `recentSignInMessage` names the
 * action ("then sign the device out within 10 minutes").
 */
export function ReauthStepFields({
  step,
  recentSignInMessage,
}: {
  step: ReauthStepState;
  recentSignInMessage: string;
}) {
  const t = useTranslations('dashboard.reauth');
  const tStep = useTranslations('dashboard.twoStep');
  const { logout } = useAuth();
  const { field, formError, formFailure } = step;
  const message =
    formError === 'recent-sign-in'
      ? recentSignInMessage
      : formError === 'locked'
        ? tStep('errors.reauthLocked')
        : formError === 'too-many-attempts'
          ? t('errors.tooManyAttempts')
          : (formFailure?.message ?? t('errors.generic'));
  return (
    <>
      {field.shown && (
        <CurrentPasswordField
          id={field.id}
          value={field.value}
          onChange={field.onChange}
          required={field.required}
          error={field.error}
        />
      )}
      {formError && (
        <div
          role='alert'
          className='flex items-start gap-sm rounded-lg border border-destructive/30 bg-destructive/5 px-md py-sm text-sm text-destructive'
        >
          <CircleAlert className='mt-xxs size-4 shrink-0' aria-hidden='true' />
          <div className='space-y-xs'>
            <p>{message}</p>
            <FailureReference reference={formFailure?.reference ?? null} />
            {formError === 'recent-sign-in' && <SignInAgainButton onClick={logout} />}
          </div>
        </div>
      )}
    </>
  );
}
