/**
 * TwoStepSection - two-step verification on the Security screen, inline:
 * off (explain, turn on), the setup (password, authenticator app, first
 * code), the backup codes shown once, and on (codes left, turn off, new
 * codes).
 *
 * The secret, its QR and URL, and the backup codes live only in this
 * component's state: the mutations that fetch them keep nothing
 * (useMfaSettings), each is reset as soon as its answer is copied here, and
 * closing a step or leaving the screen drops them.
 */

import Clipboard from '@react-native-clipboard/clipboard';
import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Linking, Share, StyleSheet, View } from 'react-native';

import {
  MFA_APP_CODE_LENGTH,
  MFA_BACKUP_CODE_LENGTH,
  isMfaAppCode,
  isMfaCode,
  normalizeMfaCode,
  type MfaSettingsErrorCode,
} from '@foodwaste/shared';

import { Button, Icon, Input, Text } from '@/design-system/components/atoms';
import { SkeletonRows } from '@/design-system/components/molecules/SkeletonRows';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { showSuccessToast } from '@/utils/toast';

import {
  useConfirmMfaSetup,
  useDisableMfa,
  useMfaStatus,
  useRefreshMfaStatus,
  useRegenerateBackupCodes,
  useStartMfaSetup,
} from '../hooks/useMfaSettings';
import {
  MFA_SETTINGS_ERROR_KEYS,
  MFA_SETTINGS_GENERIC_ERROR_KEY,
  mfaSettingsErrorCode,
} from '../utils/mfaSettingsErrors';

import type { MfaSetup, OtherSessionsOutcome } from '../services/mfaSettingsService';

const { base: sp, radius, sizing } = spacingTokens;

/** A QR the size of a card image (DESIGN.md §5.5), big enough to scan from a second phone. */
const QR_SIZE = sizing.card.imageHeight;

type OwnerAction = 'disable' | 'regenerate';

type Stage =
  | { readonly kind: 'idle' }
  | { readonly kind: 'password' }
  | { readonly kind: 'setup'; readonly setup: MfaSetup }
  /** `otherSessions`: what turning it on did to the other sessions; null for new codes. */
  | {
      readonly kind: 'codes';
      readonly codes: readonly string[];
      readonly otherSessions: OtherSessionsOutcome | null;
    }
  | { readonly kind: 'owner'; readonly action: OwnerAction };

const IDLE: Stage = Object.freeze({ kind: 'idle' });

/** A refusal shown with the field the user typed into, not in the box. */
const FIELD_ERRORS: ReadonlySet<MfaSettingsErrorCode> = new Set([
  'CURRENT_PASSWORD_INCORRECT',
  'VERIFICATION_CODE_INVALID',
]);

interface Failure {
  /** Undefined for anything that is not a two-step settings code. */
  readonly code: MfaSettingsErrorCode | undefined;
  readonly messageKey: string;
}

const failureOf = (error: unknown): Failure => {
  const code = mfaSettingsErrorCode(error);
  return {
    code,
    messageKey: code === undefined ? MFA_SETTINGS_GENERIC_ERROR_KEY : MFA_SETTINGS_ERROR_KEYS[code],
  };
};

export interface TwoStepSectionProps {
  /**
   * Whether setup should ask for the password first. The server asks for it
   * when the account has one, whatever the provider, and the client only
   * knows `authProvider`: a local account is asked; a Google, Facebook or
   * Apple account is not, until the server answers CURRENT_PASSWORD_INCORRECT
   * (a linked password), and then it is.
   */
  passwordExpected: boolean;
  /** RECENT_SIGN_IN_REQUIRED: the screen's sign-out, which leads to sign-in. */
  onSignInAgain: () => void;
}

export const TwoStepSection: React.FC<TwoStepSectionProps> = ({
  passwordExpected,
  onSignInAgain,
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const status = useMfaStatus();
  const refreshStatus = useRefreshMfaStatus();
  const startSetup = useStartMfaSetup();
  const confirmSetup = useConfirmMfaSetup();
  const disable = useDisableMfa();
  const regenerate = useRegenerateBackupCodes();

  const [stage, setStage] = useState<Stage>(IDLE);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState<Failure | null>(null);
  const [linkedPassword, setLinkedPassword] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  /** Two-step was just turned off and the server ended other sessions (this one stays). */
  const [signedOutOthers, setSignedOutOthers] = useState(false);
  /** Two-step was just turned off and every session ended, this one too: sign in again. */
  const [signedOutEverywhere, setSignedOutEverywhere] = useState(false);

  // "Your other devices were signed out" belongs to turning it off here. When
  // the status turns on underneath (the web, another phone), it goes, and it
  // does not come back if the status turns off again elsewhere. Adjusted
  // while rendering, as React advises for state derived from a change.
  const isEnabled = status.data?.isEnabled;
  const [seenEnabled, setSeenEnabled] = useState(isEnabled);
  if (isEnabled !== seenEnabled) {
    setSeenEnabled(isEnabled);
    if (isEnabled === true && signedOutOthers) setSignedOutOthers(false);
  }

  const askPassword = passwordExpected || linkedPassword;

  /** Back to the status, with every typed and received secret dropped. */
  const close = useCallback(() => {
    setStage(IDLE);
    setPassword('');
    setCode('');
    setFailure(null);
    setOpenFailed(false);
    setSignedOutOthers(false);
    setSignedOutEverywhere(false);
  }, []);

  const begin = useCallback(
    (currentPassword: string | undefined) => {
      setFailure(null);
      startSetup.mutate(currentPassword, {
        onSuccess: setup => {
          startSetup.reset();
          setPassword('');
          setCode('');
          setOpenFailed(false);
          setStage({ kind: 'setup', setup });
        },
        onError: error => {
          startSetup.reset();
          const next = failureOf(error);
          if (next.code === 'CURRENT_PASSWORD_INCORRECT' && !askPassword) {
            // A social account with a linked password: ask for it now.
            setLinkedPassword(true);
            setStage({ kind: 'password' });
            setFailure({ code: undefined, messageKey: 'profile.twoStep.passwordNeeded' });
            return;
          }
          if (next.code === 'MFA_ALREADY_ENABLED') {
            refreshStatus();
            setStage(IDLE);
            setPassword('');
          }
          setFailure(next);
        },
      });
    },
    [askPassword, refreshStatus, startSetup],
  );

  const handleTurnOn = useCallback(() => {
    setSignedOutOthers(false);
    setSignedOutEverywhere(false);
    if (askPassword) {
      setFailure(null);
      setStage({ kind: 'password' });
      return;
    }
    begin(undefined);
  }, [askPassword, begin]);

  const handleStartAgain = useCallback(() => {
    close();
    handleTurnOn();
  }, [close, handleTurnOn]);

  const handleConfirmSetup = useCallback(() => {
    setFailure(null);
    confirmSetup.mutate(code, {
      onSuccess: ({ backupCodes, otherSessions }) => {
        confirmSetup.reset();
        setCode('');
        // The server says whether turning it on ended other sessions, or this one too.
        setStage({ kind: 'codes', codes: backupCodes, otherSessions });
      },
      onError: error => {
        confirmSetup.reset();
        const next = failureOf(error);
        setCode('');
        if (next.code === 'MFA_ALREADY_ENABLED') {
          close();
          refreshStatus();
        }
        setFailure(next);
      },
    });
  }, [close, code, confirmSetup, refreshStatus]);

  const handleOwnerConfirm = useCallback(
    (action: OwnerAction) => {
      setFailure(null);
      const onError = (error: unknown) => {
        disable.reset();
        regenerate.reset();
        const next = failureOf(error);
        setCode('');
        if (next.code === 'MFA_NOT_ENABLED') {
          close();
          refreshStatus();
        }
        setFailure(next);
      };
      if (action === 'disable') {
        disable.mutate(code, {
          onSuccess: ({ otherSessions }) => {
            disable.reset();
            close();
            // Said only when it happened: the server says what turning it off ended.
            setSignedOutOthers(otherSessions === 'ended');
            setSignedOutEverywhere(otherSessions === 'all-ended');
            showSuccessToast(t('profile.twoStep.turnedOff'));
          },
          onError,
        });
        return;
      }
      regenerate.mutate(code, {
        onSuccess: ({ backupCodes }) => {
          regenerate.reset();
          setCode('');
          // New codes end no session.
          setStage({ kind: 'codes', codes: backupCodes, otherSessions: null });
        },
        onError,
      });
    },
    [close, code, disable, refreshStatus, regenerate, t],
  );

  const handleOpenApp = useCallback((url: string) => {
    setOpenFailed(false);
    Linking.openURL(url).catch(() => setOpenFailed(true));
  }, []);

  const handleCopy = useCallback(
    (text: string) => {
      Clipboard.setString(text);
      showSuccessToast(t('profile.twoStep.copied'));
    },
    [t],
  );

  const handleShare = useCallback(
    (codes: readonly string[]) => {
      Share.share({ title: t('profile.twoStep.shareTitle'), message: codes.join('\n') }).catch(
        () => undefined,
      );
    },
    [t],
  );

  const { refetch } = status;
  const handleRetry = useCallback(() => {
    refetch().catch(() => undefined);
  }, [refetch]);

  const handleSignInAgain = useCallback(() => {
    setSigningOut(true);
    onSignInAgain();
  }, [onSignInAgain]);

  const fieldError =
    failure !== null && failure.code !== undefined && FIELD_ERRORS.has(failure.code)
      ? t(failure.messageKey)
      : undefined;
  const boxError = failure !== null && fieldError === undefined ? t(failure.messageKey) : null;

  const errorBox =
    boxError === null ? null : (
      <View
        testID='two-step-error'
        accessibilityRole='alert'
        style={[
          styles.notice,
          { backgroundColor: theme.colors.errorContainer, borderColor: theme.colors.error },
        ]}
      >
        <Icon
          name='alert-circle-outline'
          family='Ionicons'
          size={16}
          color={theme.colors.onErrorContainer}
        />
        <View style={styles.noticeBody}>
          <Text variant='body.small' style={{ color: theme.colors.onErrorContainer }}>
            {boxError}
          </Text>
          {failure?.code === 'RECENT_SIGN_IN_REQUIRED' && (
            <Button
              variant='outline'
              size='md'
              onPress={handleSignInAgain}
              disabled={signingOut}
              style={styles.noticeAction}
            >
              {t('profile.twoStep.signInAgain')}
            </Button>
          )}
          {failure?.code === 'MFA_SETUP_NOT_FOUND' && (
            <Button
              variant='outline'
              size='md'
              onPress={handleStartAgain}
              style={styles.noticeAction}
            >
              {t('profile.twoStep.startAgain')}
            </Button>
          )}
        </View>
      </View>
    );

  const signedOutNote = (
    <View testID='two-step-signed-out' accessibilityLiveRegion='polite' style={styles.signedOutRow}>
      <Icon
        name='log-out-outline'
        family='Ionicons'
        size={16}
        color={theme.colors.onSurfaceVariant}
      />
      <Text variant='body.small' color='secondary' style={styles.statusText}>
        {t('profile.twoStep.otherDevicesSignedOut')}
      </Text>
    </View>
  );

  /** Every session ended, this one too; with a button when nothing else on screen signs in again. */
  const signedOutEverywhereNote = (withButton: boolean) => (
    <View
      testID='two-step-signed-out-everywhere'
      accessibilityRole='alert'
      style={styles.signedOutRow}
    >
      <Icon
        name='log-out-outline'
        family='Ionicons'
        size={16}
        color={theme.colors.onSurfaceVariant}
      />
      <View style={styles.noticeBody}>
        <Text variant='body.small' style={styles.statusText}>
          {t('profile.twoStep.signedOutEverywhere')}
        </Text>
        {withButton && (
          <Button
            variant='outline'
            size='md'
            onPress={handleSignInAgain}
            disabled={signingOut}
            style={styles.noticeAction}
          >
            {t('profile.twoStep.signInAgain')}
          </Button>
        )}
      </View>
    </View>
  );

  const renderBody = (): React.ReactNode => {
    switch (stage.kind) {
      case 'password':
        return (
          <>
            <Text variant='body.medium' color='secondary' style={styles.paragraph}>
              {t('profile.twoStep.passwordPrompt')}
            </Text>
            <Input
              label={t('profile.currentPassword')}
              value={password}
              onChangeText={text => {
                setPassword(text);
                setFailure(null);
              }}
              error={fieldError}
              placeholder={t('profile.twoStep.passwordPlaceholder')}
              secureTextEntry
              autoCapitalize='none'
              autoCorrect={false}
              autoComplete='current-password'
              textContentType='password'
              returnKeyType='done'
              style={styles.field}
              testID='two-step-password'
            />
            {errorBox}
            <Button
              variant='primary'
              size='lg'
              onPress={() => begin(password)}
              loading={startSetup.isPending}
              disabled={password === '' || startSetup.isPending}
              style={styles.action}
            >
              {t('profile.twoStep.continue')}
            </Button>
            <Button variant='outline' size='md' onPress={close} disabled={startSetup.isPending}>
              {t('common.cancel')}
            </Button>
          </>
        );

      case 'setup':
        return (
          <>
            <Text variant='body.medium' color='secondary' style={styles.paragraph}>
              {t('profile.twoStep.setupIntro')}
            </Text>
            <Button
              variant='secondary'
              size='lg'
              leftIcon='key'
              leftIconFamily='Ionicons'
              onPress={() => handleOpenApp(stage.setup.otpauthUrl)}
              style={styles.action}
            >
              {t('profile.twoStep.openApp')}
            </Button>
            {openFailed && (
              <Text variant='body.small' color='secondary' style={styles.paragraph}>
                {t('profile.twoStep.openAppFailed')}
              </Text>
            )}
            <View style={[styles.secretBox, { backgroundColor: theme.colors.surfaceVariant }]}>
              <Text variant='label.medium' color='secondary'>
                {t('profile.twoStep.manualKeyLabel')}
              </Text>
              <Text variant='code' selectable style={styles.secretText} testID='two-step-key'>
                {stage.setup.manualEntryKey}
              </Text>
              <Button
                variant='outline'
                size='md'
                leftIcon='copy-outline'
                leftIconFamily='Ionicons'
                onPress={() => handleCopy(stage.setup.manualEntryKey)}
              >
                {t('profile.twoStep.copyKey')}
              </Button>
            </View>
            <Text variant='body.small' color='secondary' style={styles.paragraph}>
              {t('profile.twoStep.qrLabel')}
            </Text>
            <Image
              source={{ uri: stage.setup.qrCode }}
              style={styles.qr}
              accessibilityLabel={t('profile.twoStep.qrA11y')}
              accessibilityHint={t('profile.twoStep.qrA11yHint')}
              accessibilityIgnoresInvertColors
              testID='two-step-qr'
            />
            <Input
              label={t('profile.twoStep.setupCodeLabel')}
              value={code}
              // No maxLength: the field would cut a pasted "123 456" before the
              // space is dropped. The code is cut after it is read.
              onChangeText={text => {
                setCode(normalizeMfaCode(text).slice(0, MFA_APP_CODE_LENGTH));
                setFailure(null);
              }}
              error={fieldError}
              placeholder='123456'
              keyboardType='number-pad'
              autoComplete='one-time-code'
              textContentType='oneTimeCode'
              style={styles.field}
              testID='two-step-setup-code'
            />
            {errorBox}
            <Button
              variant='primary'
              size='lg'
              onPress={handleConfirmSetup}
              loading={confirmSetup.isPending}
              disabled={!isMfaAppCode(code) || confirmSetup.isPending}
              style={styles.action}
            >
              {t('profile.twoStep.confirm')}
            </Button>
            <Button variant='outline' size='md' onPress={close} disabled={confirmSetup.isPending}>
              {t('common.cancel')}
            </Button>
          </>
        );

      case 'codes':
        return (
          <>
            <Text variant='cardTitle' style={styles.heading}>
              {t('profile.twoStep.backupTitle')}
            </Text>
            <Text variant='body.medium' color='secondary' style={styles.paragraph}>
              {t('profile.twoStep.backupDescription')}
            </Text>
            {stage.otherSessions === 'ended' && signedOutNote}
            {stage.otherSessions === 'all-ended' && signedOutEverywhereNote(false)}
            <View
              style={[styles.secretBox, { backgroundColor: theme.colors.surfaceVariant }]}
              testID='two-step-backup-codes'
            >
              {stage.codes.map(backupCode => (
                <Text key={backupCode} variant='code' selectable>
                  {backupCode}
                </Text>
              ))}
            </View>
            <View style={styles.row}>
              <Button
                variant='outline'
                size='md'
                leftIcon='copy-outline'
                leftIconFamily='Ionicons'
                onPress={() => handleCopy(stage.codes.join('\n'))}
                style={styles.rowItem}
              >
                {t('profile.twoStep.copyAll')}
              </Button>
              <Button
                variant='outline'
                size='md'
                leftIcon='share-social-outline'
                leftIconFamily='Ionicons'
                onPress={() => handleShare(stage.codes)}
                style={styles.rowItem}
              >
                {t('profile.twoStep.share')}
              </Button>
            </View>
            <Button
              variant='primary'
              size='lg'
              // This session ended too: once the codes are saved, sign in again.
              onPress={stage.otherSessions === 'all-ended' ? handleSignInAgain : close}
            >
              {t('profile.twoStep.saved')}
            </Button>
          </>
        );

      case 'owner': {
        const pending = disable.isPending || regenerate.isPending;
        return (
          <>
            <Text variant='body.medium' color='secondary' style={styles.paragraph}>
              {stage.action === 'disable'
                ? t('profile.twoStep.disablePrompt')
                : t('profile.twoStep.regeneratePrompt')}
            </Text>
            <Input
              label={t('profile.twoStep.ownerCodeLabel')}
              value={code}
              onChangeText={text => {
                setCode(normalizeMfaCode(text).slice(0, MFA_BACKUP_CODE_LENGTH));
                setFailure(null);
              }}
              error={fieldError}
              autoCapitalize='characters'
              autoCorrect={false}
              autoComplete='one-time-code'
              textContentType='oneTimeCode'
              style={styles.field}
              testID='two-step-owner-code'
            />
            {errorBox}
            <Button
              variant={stage.action === 'disable' ? 'danger' : 'primary'}
              size='lg'
              onPress={() => handleOwnerConfirm(stage.action)}
              loading={pending}
              disabled={!isMfaCode(code) || pending}
              style={styles.action}
            >
              {stage.action === 'disable'
                ? t('profile.twoStep.turnOff')
                : t('profile.twoStep.newCodes')}
            </Button>
            <Button variant='outline' size='md' onPress={close} disabled={pending}>
              {t('common.cancel')}
            </Button>
          </>
        );
      }

      case 'idle':
        return renderStatus();
    }
  };

  const renderStatus = (): React.ReactNode => {
    if (status.data === undefined) {
      // Offline with nothing cached the query is paused, not failed: it gets
      // the failure's answer and Retry, never an endless skeleton.
      const paused = status.fetchStatus === 'paused';
      if ((status.isError && !status.isFetching) || paused) {
        return (
          <View
            testID='two-step-load-error'
            style={[
              styles.notice,
              { backgroundColor: theme.colors.errorContainer, borderColor: theme.colors.error },
            ]}
          >
            <Icon
              name='alert-circle-outline'
              family='Ionicons'
              size={16}
              color={theme.colors.onErrorContainer}
            />
            <View style={styles.noticeBody}>
              <Text variant='body.small' style={{ color: theme.colors.onErrorContainer }}>
                {t('profile.twoStep.loadFailed')}
              </Text>
              <Button variant='outline' size='md' onPress={handleRetry} style={styles.noticeAction}>
                {t('common.retry')}
              </Button>
            </View>
          </View>
        );
      }
      return (
        <SkeletonRows rows={1} label={t('profile.twoStep.loading')} testID='two-step-loading' />
      );
    }

    if (!status.data.isEnabled) {
      return (
        <>
          <Text variant='body.medium' color='secondary' style={styles.paragraph}>
            {t('profile.twoStep.offDescription')}
          </Text>
          {signedOutOthers && signedOutNote}
          {signedOutEverywhere && signedOutEverywhereNote(true)}
          {errorBox}
          <Button
            variant='primary'
            size='lg'
            onPress={handleTurnOn}
            loading={startSetup.isPending}
            disabled={startSetup.isPending}
          >
            {t('profile.twoStep.turnOn')}
          </Button>
        </>
      );
    }

    const remaining = status.data.backupCodesRemaining;
    return (
      <>
        <View style={styles.statusRow}>
          <Icon
            name='shield-checkmark-outline'
            family='Ionicons'
            size={20}
            color={theme.colors.primary}
          />
          <Text variant='body.medium' weight='medium' style={styles.statusText}>
            {t('profile.twoStep.onStatus')}
          </Text>
        </View>
        <Text
          variant='body.medium'
          color={remaining === 0 ? 'warning' : 'secondary'}
          style={styles.paragraph}
          testID='two-step-remaining'
        >
          {remaining === 0
            ? t('profile.twoStep.noCodesLeft')
            : t('profile.twoStep.codesRemaining', { count: remaining })}
        </Text>
        {errorBox}
        <Button
          variant={remaining === 0 ? 'primary' : 'outline'}
          size='md'
          onPress={() => {
            setFailure(null);
            setStage({ kind: 'owner', action: 'regenerate' });
          }}
          style={styles.action}
        >
          {t('profile.twoStep.newCodes')}
        </Button>
        <Button
          variant='outline'
          size='md'
          onPress={() => {
            setFailure(null);
            setStage({ kind: 'owner', action: 'disable' });
          }}
        >
          {t('profile.twoStep.turnOff')}
        </Button>
      </>
    );
  };

  return (
    <View testID='two-step-section'>
      <Text variant='sectionTitle' style={styles.heading}>
        {t('profile.twoStep.title')}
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
  field: {
    marginBottom: sp.md,
  },
  action: {
    marginBottom: sp[3],
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderRadius: radius.md,
    borderWidth: 1,
    padding: sp[3],
    marginBottom: sp.md,
    gap: sp.sm,
  },
  noticeBody: {
    flex: 1,
  },
  noticeAction: {
    marginTop: sp.sm,
    alignSelf: 'flex-start',
  },
  secretBox: {
    borderRadius: radius.md,
    padding: sp.md,
    marginBottom: sp.md,
    gap: sp.sm,
  },
  secretText: {
    marginBottom: sp.xs,
  },
  qr: {
    width: QR_SIZE,
    height: QR_SIZE,
    alignSelf: 'center',
    marginBottom: sp.md,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: sp.sm,
    marginBottom: sp[3],
  },
  rowItem: {
    flexGrow: 1,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    marginBottom: sp.xs,
  },
  statusText: {
    flex: 1,
  },
  signedOutRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: sp.sm,
    marginBottom: sp.md,
  },
});
