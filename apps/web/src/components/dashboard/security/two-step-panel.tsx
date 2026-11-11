'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CircleAlert, Copy, LoaderCircle } from 'lucide-react';
import { Button, Input, Label } from '@foodwaste/ui';
import {
  isMfaAppCode,
  isMfaCode,
  normalizeMfaCode,
  type MfaSettingsErrorCode,
} from '@foodwaste/shared';

import { useAuth } from '@/hooks/use-auth';
import {
  useConfirmMfaSetup,
  useDisableMfa,
  useProfile,
  useRegenerateBackupCodes,
  useStartMfaSetup,
} from '@/hooks/use-settings';
import { socialProviderOf } from '@/lib/sign-in-provider';
import type { MfaSetup, OtherSessionsOutcome } from '@/types/settings';

import { BackupCodesPanel } from './backup-codes-panel';
import { MFA_ERROR_COPY, mfaSettingsErrorOf } from './two-step-errors';

/** The panels the section's own buttons open; the others follow from these. */
export type TwoStepPanelStart = 'start' | 'disable' | 'regenerate';

/**
 * What the status says once a panel closes: a refusal (the status had changed
 * elsewhere), or what turning two-step off did to the sessions: the other
 * devices signed out, or every device, this one too (sign in again).
 */
export type TwoStepNotice =
  | { readonly kind: 'refused'; readonly code: MfaSettingsErrorCode }
  | { readonly kind: 'signed-out-others' }
  | { readonly kind: 'signed-out-everywhere' };

/** The status line turning two-step off leaves, from what the server says it did. */
const NOTICE_AFTER_OFF: Readonly<Record<OtherSessionsOutcome, TwoStepNotice | null>> = {
  ended: { kind: 'signed-out-others' },
  'all-ended': { kind: 'signed-out-everywhere' },
  unchanged: null,
};

/**
 * What the panel shows. The pending secret and the backup codes live only here,
 * in component state: never logged, cached, stored or put in a URL, and gone
 * when the panel closes or the section unmounts.
 */
type Panel =
  | { kind: 'start' }
  | { kind: 'scan'; setup: MfaSetup }
  /** `otherSessions`: what turning it on did to the other sessions; null for new codes. */
  | { kind: 'codes'; codes: string[]; otherSessions: OtherSessionsOutcome | null }
  | { kind: 'disable' }
  | { kind: 'regenerate' };

/** A refusal shown above the panel's buttons; `code: null` is the generic sentence. */
interface FormError {
  code: MfaSettingsErrorCode | null;
}

const PASSWORD_ID = 'two-step-password';
const CODE_ID = 'two-step-code';
const FIELD_ERROR_ID = 'two-step-field-error';

/** Codes that belong to the field being typed in, not to the form. */
const FIELD_CODES: ReadonlySet<MfaSettingsErrorCode> = new Set([
  'CURRENT_PASSWORD_INCORRECT',
  'VERIFICATION_CODE_INVALID',
]);

const INPUT_CLASS = 'h-11 text-md md:text-base aria-[invalid=true]:border-destructive';

export interface TwoStepPanelProps {
  initial: TwoStepPanelStart;
  /** Back to the status, with what it should say (nothing: `null`). */
  onClose: (notice: TwoStepNotice | null) => void;
}

/**
 * The forms of the two-step section, loaded only when one opens (the section's
 * status view stays light on every security page): turn it on (the password
 * when the account has one, a QR code and a key, a code from the app, then the
 * backup codes once), get new codes, or turn it off, each with a code.
 *
 * The web knows how an account signs in (`authProvider`) but not whether a
 * social account also has a password, which the API asks for whenever there is
 * one. A password account is asked for it; a social account gets the same
 * field, optional, labelled for accounts that have one.
 */
export function TwoStepPanel({ initial, onClose }: TwoStepPanelProps) {
  const t = useTranslations('dashboard.twoStep');
  const profile = useProfile();
  const { logout } = useAuth();
  const startSetup = useStartMfaSetup();
  const confirmSetup = useConfirmMfaSetup();
  const disable = useDisableMfa();
  const regenerate = useRegenerateBackupCodes();

  const [panel, setPanel] = useState<Panel>({ kind: initial });
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [formError, setFormError] = useState<FormError | null>(null);
  const [keyCopied, setKeyCopied] = useState(false);

  // A profile that cannot be read is treated as social: the field is then optional.
  const hasPasswordForSure =
    profile.data !== undefined && socialProviderOf(profile.data.authProvider) === null;
  const busy =
    startSetup.isPending || confirmSetup.isPending || disable.isPending || regenerate.isPending;

  function open(next: Panel) {
    setPanel(next);
    setPassword('');
    setCode('');
    setFieldError('');
    setFormError(null);
    setKeyCopied(false);
  }

  const close = () => onClose(null);

  /** Places a refusal: on the field it is about, above the buttons, or on the status. */
  function showFailure(error: unknown) {
    const failure = mfaSettingsErrorOf(error);
    if (failure !== null && FIELD_CODES.has(failure)) {
      setFieldError(t(MFA_ERROR_COPY[failure]));
      setFormError(null);
      requestAnimationFrame(() =>
        document
          .getElementById(failure === 'CURRENT_PASSWORD_INCORRECT' ? PASSWORD_ID : CODE_ID)
          ?.focus(),
      );
      return;
    }
    if (failure === 'MFA_ALREADY_ENABLED' || failure === 'MFA_NOT_ENABLED') {
      // The status was stale (changed in another tab or on the phone): the
      // panel closes on the status the hook reads again, with the reason.
      onClose({ kind: 'refused', code: failure });
      return;
    }
    setFieldError('');
    setFormError({ code: failure });
  }

  async function handleStart(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (hasPasswordForSure && password === '') {
      setFieldError(t('passwordRequired'));
      return;
    }
    setFieldError('');
    setFormError(null);
    try {
      const setup = await startSetup.mutateAsync(
        password === '' ? {} : { currentPassword: password },
      );
      startSetup.reset();
      open({ kind: 'scan', setup });
    } catch (error: unknown) {
      showFailure(error);
    }
  }

  async function handleConfirm(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const appCode = normalizeMfaCode(code);
    if (!isMfaAppCode(appCode)) {
      setFieldError(t('codeFormat'));
      return;
    }
    setFieldError('');
    setFormError(null);
    try {
      const { backupCodes, otherSessions } = await confirmSetup.mutateAsync({ code: appCode });
      confirmSetup.reset();
      // The server says whether turning it on ended other sessions, or this one too.
      open({ kind: 'codes', codes: backupCodes, otherSessions });
    } catch (error: unknown) {
      showFailure(error);
    }
  }

  async function handleCodeAction(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const typed = normalizeMfaCode(code);
    if (!isMfaCode(typed)) {
      setFieldError(t('anyCodeFormat'));
      return;
    }
    setFieldError('');
    setFormError(null);
    try {
      if (panel.kind === 'disable') {
        const { otherSessions } = await disable.mutateAsync({ code: typed });
        disable.reset();
        onClose(NOTICE_AFTER_OFF[otherSessions]);
      } else {
        const { backupCodes } = await regenerate.mutateAsync({ code: typed });
        regenerate.reset();
        // New codes end no session.
        open({ kind: 'codes', codes: backupCodes, otherSessions: null });
      }
    } catch (error: unknown) {
      showFailure(error);
    }
  }

  async function copyKey(key: string) {
    try {
      await navigator.clipboard.writeText(key);
      setKeyCopied(true);
    } catch {
      setKeyCopied(false);
      setFormError({ code: null });
    }
  }

  // ── Pieces ──

  const fieldErrorLine = fieldError ? (
    <p id={FIELD_ERROR_ID} className='flex items-start gap-xs text-sm text-error'>
      <CircleAlert className='mt-xxs size-4 shrink-0' aria-hidden='true' />
      <span>{fieldError}</span>
    </p>
  ) : null;

  const invalidProps = fieldError
    ? ({ 'aria-invalid': true, 'aria-describedby': FIELD_ERROR_ID } as const)
    : {};

  const formErrorBox = formError ? (
    <div
      role='alert'
      className='flex items-start gap-sm rounded-lg border border-destructive/30 bg-destructive/5 px-md py-sm text-sm text-destructive'
    >
      <CircleAlert className='mt-xxs size-4 shrink-0' aria-hidden='true' />
      <div className='space-y-xs'>
        <p>{formError.code ? t(MFA_ERROR_COPY[formError.code]) : t('errors.generic')}</p>
        {formError.code === 'RECENT_SIGN_IN_REQUIRED' && (
          <button
            type='button'
            onClick={logout}
            className='min-h-11 font-medium underline underline-offset-2'
          >
            {t('signInAgain')}
          </button>
        )}
        {formError.code === 'MFA_SETUP_NOT_FOUND' && (
          <button
            type='button'
            onClick={() => open({ kind: 'start' })}
            className='min-h-11 font-medium underline underline-offset-2'
          >
            {t('startAgain')}
          </button>
        )}
      </div>
    </div>
  ) : null;

  const actions = (submitLabel: string, pendingLabel: string, pending: boolean) => (
    <div className='flex flex-wrap gap-sm'>
      <Button type='submit' disabled={busy} className='h-11 text-sm'>
        {pending && <LoaderCircle className='me-sm size-4 animate-spin' aria-hidden='true' />}
        {pending ? pendingLabel : submitLabel}
      </Button>
      <Button
        type='button'
        variant='outline'
        disabled={busy}
        className='h-11 text-sm'
        onClick={close}
      >
        {t('cancel')}
      </Button>
    </div>
  );

  const codeField = (label: string, hint: string, appOnly: boolean) => (
    <div className='space-y-xs'>
      <Label htmlFor={CODE_ID}>{label}</Label>
      <p className='text-sm text-muted-foreground'>{hint}</p>
      <Input
        id={CODE_ID}
        value={code}
        onChange={event => {
          setCode(event.target.value);
          setFieldError('');
        }}
        autoComplete='one-time-code'
        inputMode={appOnly ? 'numeric' : 'text'}
        autoCapitalize='characters'
        spellCheck={false}
        maxLength={appOnly ? 7 : 9}
        dir='ltr'
        className={`${INPUT_CLASS} font-mono tracking-wider`}
        {...invalidProps}
      />
      {fieldErrorLine}
    </div>
  );

  switch (panel.kind) {
    case 'start':
      return (
        <form onSubmit={handleStart} className='space-y-md' noValidate>
          <div className='space-y-xs'>
            <Label htmlFor={PASSWORD_ID}>
              {hasPasswordForSure ? t('passwordLabel') : t('passwordOptionalLabel')}
            </Label>
            {!hasPasswordForSure && (
              <p className='text-sm text-muted-foreground'>{t('passwordOptionalHint')}</p>
            )}
            <Input
              id={PASSWORD_ID}
              type='password'
              value={password}
              onChange={event => {
                setPassword(event.target.value);
                setFieldError('');
              }}
              autoComplete='current-password'
              className={INPUT_CLASS}
              {...invalidProps}
            />
            {fieldErrorLine}
          </div>
          {formErrorBox}
          {actions(t('continue'), t('working'), startSetup.isPending)}
        </form>
      );
    case 'scan':
      return (
        <form onSubmit={handleConfirm} className='space-y-md' noValidate>
          <p className='text-sm text-muted-foreground'>{t('scanDescription')}</p>
          {/* A PNG data URL from the API; the CSP allows data: images. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={panel.setup.qrCode}
            alt={t('qrAlt')}
            width={192}
            height={192}
            className='size-48 rounded-lg border border-border bg-background'
          />
          <div className='space-y-xs'>
            <p className='text-sm font-medium text-foreground'>{t('manualKeyLabel')}</p>
            <div className='flex flex-wrap items-center gap-sm'>
              <code
                dir='ltr'
                className='break-all rounded bg-muted px-sm py-xs font-mono text-sm text-foreground'
              >
                {panel.setup.manualEntryKey}
              </code>
              <Button
                type='button'
                variant='outline'
                className='h-11 text-sm'
                onClick={() => void copyKey(panel.setup.manualEntryKey)}
              >
                <Copy className='me-sm size-4' aria-hidden='true' />
                {t('copyKey')}
              </Button>
            </div>
            <p aria-live='polite' className='text-sm text-muted-foreground empty:hidden'>
              {keyCopied ? t('keyCopied') : ''}
            </p>
          </div>
          {codeField(t('setupCodeLabel'), t('setupCodeHint'), true)}
          {formErrorBox}
          {actions(t('turnOn'), t('working'), confirmSetup.isPending)}
        </form>
      );
    case 'codes':
      return (
        <BackupCodesPanel
          codes={panel.codes}
          otherSessions={panel.otherSessions}
          // This session ended too: once the codes are saved, sign in again.
          onDone={panel.otherSessions === 'all-ended' ? logout : close}
        />
      );
    case 'disable':
    case 'regenerate':
      return (
        <form onSubmit={handleCodeAction} className='space-y-md' noValidate>
          <p className='text-sm text-muted-foreground'>
            {panel.kind === 'disable' ? t('disableDescription') : t('regenerateDescription')}
          </p>
          {codeField(t('anyCodeLabel'), t('anyCodeHint'), false)}
          {formErrorBox}
          {panel.kind === 'disable'
            ? actions(t('turnOff'), t('working'), disable.isPending)
            : actions(t('newCodes'), t('working'), regenerate.isPending)}
        </form>
      );
  }
}
