/**
 * SignedInDevicesSection - the account's signed-in devices on the Security
 * screen, inline: each device with its name and last activity, "This
 * device" on the one in hand, "Sign out" on every other one, and "Sign out
 * all other devices" under the list.
 *
 * Signing another device out re-authenticates first (OWASP ASVS 4.0.3
 * 3.3.4), so a stolen session cannot sign its owner out. Every account
 * confirms inline first (ReauthConfirmStep): an account the app knows has a
 * password types it there; any other confirms with the button, and the
 * server asks for a recent sign-in, or answers CURRENT_PASSWORD_INCORRECT
 * when the account has a linked password, which opens the field. The
 * password lives only in this component's state: cleared after every
 * attempt, never logged, and the mutation that carries it keeps nothing
 * (useSignedInDevices).
 */

import { type SessionSignOutErrorCode } from '@foodwaste/shared';
import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Button, Icon, Text } from '@/design-system/components/atoms';
import { SkeletonRows } from '@/design-system/components/molecules/SkeletonRows';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { useTunisToday } from '@/hooks/useTunisToday';
import { httpStatusOf } from '@/utils/errorChain';
import { showInfoToast, showSuccessToast } from '@/utils/toast';

import {
  isSessionAlreadyGone,
  sessionSignOutErrorCode,
  useSignOutDevice,
  useSignOutOtherDevices,
  useSignedInDevices,
} from '../hooks/useSignedInDevices';
import {
  deviceIconName,
  describeDevice,
  lastActiveAt,
  lastActiveParts,
} from '../utils/sessionDevices';

import { ReauthConfirmStep, ReauthNotice } from './ReauthConfirmStep';

import type { ActiveSession } from '../services/sessionsService';

const { base: sp, radius } = spacingTokens;

/** The leading device icon: its size, and the skeleton tile that holds its place. */
const DEVICE_ICON_SIZE = 20;
const SKELETON_LEADING = { size: DEVICE_ICON_SIZE, borderRadius: radius.sm } as const;

/** What a sign-out targets: one other device, or every other one. */
type Target =
  | { readonly kind: 'one'; readonly sessionId: string; readonly label: string }
  | { readonly kind: 'others' };

interface Failure {
  /** Shown with the password field rather than in the box. */
  readonly field: boolean;
  readonly messageKey: string;
  /** RECENT_SIGN_IN_REQUIRED: the box offers "Sign in again". */
  readonly signInAgain: boolean;
}

/**
 * What each sign-out refusal shows, typed over the shared list so a code
 * added there does not compile here until it is handled. SESSION_NOT_FOUND
 * shows no failure: `onRefused` says the device was already signed out and
 * reads the list again before it gets here.
 */
const FAILURE_BY_CODE: Readonly<Record<SessionSignOutErrorCode, Failure | null>> = Object.freeze({
  SESSION_NOT_FOUND: null,
  CURRENT_PASSWORD_INCORRECT: {
    field: true,
    messageKey: 'profile.devices.errors.passwordIncorrect',
    signInAgain: false,
  },
  RECENT_SIGN_IN_REQUIRED: {
    field: false,
    messageKey: 'profile.devices.errors.recentSignInRequired',
    signInAgain: true,
  },
  REAUTH_TEMPORARILY_LOCKED: {
    field: false,
    messageKey: 'profile.devices.errors.locked',
    signInAgain: false,
  },
});

/** 429 without one of the codes above: the route's own rate limit (TOO_MANY_REQUESTS). */
const TOO_MANY_REQUESTS: Failure = Object.freeze({
  field: false,
  messageKey: 'profile.devices.errors.tooManyRequests',
  signInAgain: false,
});

/** Anything else (no connection, a 5xx, a code this app does not know): try again. */
const failureOf = (error: unknown, target: Target): Failure => {
  const code = sessionSignOutErrorCode(error);
  const known = code === undefined ? null : FAILURE_BY_CODE[code];
  if (known !== null) return known;
  if (httpStatusOf(error) === 429) return TOO_MANY_REQUESTS;
  return {
    field: false,
    messageKey:
      target.kind === 'one'
        ? 'profile.devices.signOutFailed'
        : 'profile.devices.signOutOthersFailed',
    signInAgain: false,
  };
};

/** The one in hand first, then the most recently active. */
const byRelevance = (a: ActiveSession, b: ActiveSession): number => {
  if (a.isCurrentSession !== b.isCurrentSession) return a.isCurrentSession ? -1 : 1;
  return (lastActiveAt(b)?.getTime() ?? 0) - (lastActiveAt(a)?.getTime() ?? 0);
};

export interface SignedInDevicesSectionProps {
  /**
   * Whether the confirm step shows the password field from the start: the
   * account is known to be local (`authProvider === 'local'`). The server
   * asks for the password when the account has one, whatever the provider;
   * for any other account (Google, Facebook, Apple, or a stored user with no
   * `authProvider`) the field opens when the server answers
   * CURRENT_PASSWORD_INCORRECT.
   */
  passwordExpected: boolean;
  /** RECENT_SIGN_IN_REQUIRED: the screen's sign-out, which leads to sign-in. */
  onSignInAgain: () => void;
}

export const SignedInDevicesSection: React.FC<SignedInDevicesSectionProps> = ({
  passwordExpected,
  onSignInAgain,
}) => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const today = useTunisToday();
  const devices = useSignedInDevices();
  const signOutDevice = useSignOutDevice();
  const signOutOthers = useSignOutOtherDevices();

  /** The sign-out being confirmed; null when none is open. */
  const [step, setStep] = useState<Target | null>(null);
  const [password, setPassword] = useState('');
  const [failure, setFailure] = useState<Failure | null>(null);
  const [linkedPassword, setLinkedPassword] = useState(false);
  const [signingIn, setSigningIn] = useState(false);

  const askPassword = passwordExpected || linkedPassword;
  const busy = signOutDevice.isPending || signOutOthers.isPending;

  const sessions = useMemo(
    () => (devices.data === undefined ? undefined : [...devices.data].sort(byRelevance)),
    [devices.data],
  );
  const hasOthers = sessions?.some(session => !session.isCurrentSession) ?? false;

  const close = useCallback(() => {
    setStep(null);
    setPassword('');
    setFailure(null);
  }, []);

  const onRefused = useCallback(
    (error: unknown, target: Target) => {
      signOutDevice.reset();
      signOutOthers.reset();
      if (target.kind === 'one' && isSessionAlreadyGone(error)) {
        // Already signed out elsewhere: say so; the list is read again (a
        // failed read says so above the list, with Retry).
        close();
        showInfoToast(t('profile.devices.alreadySignedOut', { device: target.label }));
        return;
      }
      const next = failureOf(error, target);
      if (next.field && !askPassword) {
        // An account with a linked password: ask for it now.
        setLinkedPassword(true);
        setFailure({
          field: false,
          messageKey: 'profile.devices.passwordNeeded',
          signInAgain: false,
        });
        return;
      }
      setFailure(next);
    },
    [askPassword, close, signOutDevice, signOutOthers, t],
  );

  const send = useCallback(
    (target: Target) => {
      const currentPassword = askPassword ? password : undefined;
      // Never kept past the attempt, whatever its answer.
      setPassword('');
      setFailure(null);
      if (target.kind === 'one') {
        signOutDevice.mutate(
          { sessionId: target.sessionId, currentPassword },
          {
            onSuccess: () => {
              signOutDevice.reset();
              close();
              showSuccessToast(t('profile.devices.signedOut', { device: target.label }));
            },
            onError: error => onRefused(error, target),
          },
        );
        return;
      }
      signOutOthers.mutate(currentPassword, {
        onSuccess: endedCount => {
          signOutOthers.reset();
          close();
          showSuccessToast(
            t(
              endedCount > 0
                ? 'profile.devices.othersSignedOut'
                : 'profile.devices.noOthersSignedOut',
            ),
          );
        },
        onError: error => onRefused(error, target),
      });
    },
    [askPassword, close, onRefused, password, signOutDevice, signOutOthers, t],
  );

  /** A tap on "Sign out" or "Sign out all other devices": the confirm step opens. */
  const request = useCallback((target: Target) => {
    setStep(target);
    setPassword('');
    setFailure(null);
  }, []);

  const changePassword = useCallback((text: string) => {
    setPassword(text);
    setFailure(null);
  }, []);

  const { refetch } = devices;
  const handleRetry = useCallback(() => {
    refetch().catch(() => undefined);
  }, [refetch]);

  const handleSignInAgain = useCallback(() => {
    setSigningIn(true);
    onSignInAgain();
  }, [onSignInAgain]);

  const confirmMessage = (target: Target): string => {
    if (target.kind === 'one') {
      return askPassword
        ? t('profile.devices.confirmOne', { device: target.label })
        : t('profile.devices.confirmOneNoPassword', { device: target.label });
    }
    return askPassword
      ? t('profile.devices.confirmOthers')
      : t('profile.devices.confirmOthersNoPassword');
  };

  const renderStep = (target: Target): React.ReactNode => {
    return (
      <ReauthConfirmStep
        testID='devices-step'
        message={confirmMessage(target)}
        askPassword={askPassword}
        password={password}
        onChangePassword={changePassword}
        fieldError={failure?.field === true ? t(failure.messageKey) : undefined}
        notice={
          failure === null || failure.field ? null : (
            <ReauthNotice
              testID='devices-error'
              message={t(failure.messageKey)}
              onSignInAgain={failure.signInAgain ? handleSignInAgain : undefined}
              signingIn={signingIn}
            />
          )
        }
        confirmLabel={
          target.kind === 'one' ? t('profile.devices.signOut') : t('profile.devices.signOutOthers')
        }
        onConfirm={() => send(target)}
        onCancel={close}
        busy={busy}
      />
    );
  };

  const renderRow = (session: ActiveSession): React.ReactNode => {
    const label = describeDevice(session.deviceInfo) ?? t('profile.devices.unknownDevice');
    const active = lastActiveParts(session, i18n.language, today);
    return (
      <View key={session.sessionId} style={styles.row} testID={`device-${session.sessionId}`}>
        <Icon
          name={deviceIconName(session.deviceInfo)}
          family='Ionicons'
          size={DEVICE_ICON_SIZE}
          color={theme.colors.onSurfaceVariant}
        />
        <View style={styles.rowBody}>
          <Text variant='body.medium' weight='medium'>
            {label}
          </Text>
          {session.isCurrentSession && (
            <Text variant='label.medium' color='primary'>
              {t('profile.devices.thisDevice')}
            </Text>
          )}
          {active !== null && (
            <Text variant='body.small' color='secondary'>
              {t('profile.devices.lastActive', active)}
            </Text>
          )}
        </View>
        {!session.isCurrentSession && (
          <Button
            variant='outline'
            size='md'
            onPress={() => request({ kind: 'one', sessionId: session.sessionId, label })}
            disabled={busy}
            accessibilityLabel={t('profile.devices.signOutA11y', { device: label })}
            accessibilityHint={t('profile.devices.signOutHint')}
            testID={`device-sign-out-${session.sessionId}`}
          >
            {t('profile.devices.signOut')}
          </Button>
        )}
      </View>
    );
  };

  const renderBody = (): React.ReactNode => {
    if (sessions === undefined) {
      // Offline with nothing cached the query is paused, not failed: it gets
      // the failure's answer and Retry, never an endless skeleton.
      const paused = devices.fetchStatus === 'paused';
      if ((devices.isError && !devices.isFetching) || paused) {
        return (
          <ReauthNotice
            testID='devices-load-error'
            message={t('profile.devices.loadFailed')}
            onRetry={handleRetry}
          />
        );
      }
      return (
        <SkeletonRows
          rows={2}
          leading={SKELETON_LEADING}
          label={t('profile.devices.loading')}
          testID='devices-loading'
        />
      );
    }

    // A read that failed after one that worked: the last list stays, and
    // says it may be out of date, with Retry.
    const refreshFailed = devices.isError && !devices.isFetching;
    const refreshNotice = refreshFailed ? (
      <ReauthNotice
        testID='devices-refresh-error'
        message={t('profile.devices.refreshFailed')}
        onRetry={handleRetry}
      />
    ) : null;

    if (sessions.length === 0) {
      return (
        <>
          {refreshNotice}
          <Text variant='body.medium' color='secondary' testID='devices-empty'>
            {t('profile.devices.empty')}
          </Text>
        </>
      );
    }

    return (
      <>
        {refreshNotice}
        {sessions.map(renderRow)}
        {step !== null && renderStep(step)}
        {hasOthers && step?.kind !== 'others' && (
          <Button
            variant='outline'
            size='md'
            leftIcon='log-out-outline'
            leftIconFamily='Ionicons'
            onPress={() => request({ kind: 'others' })}
            disabled={busy}
            style={styles.othersAction}
            testID='devices-sign-out-others'
          >
            {t('profile.devices.signOutOthers')}
          </Button>
        )}
      </>
    );
  };

  return (
    <View testID='devices-section'>
      <Text variant='sectionTitle' style={styles.heading}>
        {t('profile.devices.title')}
      </Text>
      <Text variant='body.medium' color='secondary' style={styles.paragraph}>
        {t('profile.devices.description')}
      </Text>
      {renderBody()}
    </View>
  );
};

const styles = StyleSheet.create({
  heading: {
    marginBottom: sp.xs,
  },
  paragraph: {
    marginBottom: sp.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp[3],
    paddingVertical: sp[3],
  },
  rowBody: {
    flex: 1,
    gap: sp.xs,
  },
  othersAction: {
    marginTop: sp.md,
  },
});
