/**
 * ReauthConfirmStep - the inline confirm step before a sensitive action
 * (signing another device out, signing every other device out, closing the
 * account), shown where the action was tapped: an Alert cannot take a
 * password on Android.
 *
 * Re-authentication (OWASP ASVS 4.0.3 3.3.4) is the server's: an account with
 * a password sends it, one without (Google, Facebook, Apple) needs a recent
 * sign-in. The field is shown only when the password is asked for
 * (`askPassword`): a local account from the start, a social account once the
 * server answered CURRENT_PASSWORD_INCORRECT (it has a linked password). Any
 * other account confirms with the button alone. The password stays in the
 * caller's state, cleared after every attempt.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Button, Icon, Input, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp, radius } = spacingTokens;

export interface ReauthNoticeProps {
  /** The sentence shown, already translated. */
  message: string;
  /** RECENT_SIGN_IN_REQUIRED: offers "Sign in again". */
  onSignInAgain?: (() => void) | undefined;
  /** Disables "Sign in again" once tapped. */
  signingIn?: boolean;
  /** "Try again": a list that could not be read. */
  onRetry?: (() => void) | undefined;
  testID: string;
}

/** The error box: why a step was refused, or why a list could not be read. */
export const ReauthNotice: React.FC<ReauthNoticeProps> = ({
  message,
  onSignInAgain,
  signingIn = false,
  onRetry,
  testID,
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View
      testID={testID}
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
          {message}
        </Text>
        {onSignInAgain !== undefined && (
          <Button
            variant='outline'
            size='md'
            onPress={onSignInAgain}
            disabled={signingIn}
            style={styles.noticeAction}
          >
            {t('profile.devices.signInAgain')}
          </Button>
        )}
        {onRetry !== undefined && (
          <Button variant='outline' size='md' onPress={onRetry} style={styles.noticeAction}>
            {t('common.retry')}
          </Button>
        )}
      </View>
    </View>
  );
};

export interface ReauthConfirmStepProps {
  /** What confirming does, already translated. */
  message: string;
  /** Show the password field (the account has a password, or the server said so). */
  askPassword: boolean;
  password: string;
  onChangePassword: (text: string) => void;
  /** CURRENT_PASSWORD_INCORRECT, shown with the field. */
  fieldError?: string | undefined;
  /** Any other refusal, shown in the box under the field. */
  notice?: React.ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** The request is in flight: the confirm spins, nothing else can be tapped. */
  busy: boolean;
  /** Test ids: `${testID}`, `${testID}-password`, `${testID}-confirm`, `${testID}-cancel`. */
  testID: string;
}

export const ReauthConfirmStep: React.FC<ReauthConfirmStepProps> = ({
  message,
  askPassword,
  password,
  onChangePassword,
  fieldError,
  notice,
  confirmLabel,
  onConfirm,
  onCancel,
  busy,
  testID,
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View testID={testID} style={[styles.step, { backgroundColor: theme.colors.surfaceVariant }]}>
      <Text variant='body.medium' color='secondary' style={styles.paragraph}>
        {message}
      </Text>
      {askPassword && (
        <Input
          label={t('profile.currentPassword')}
          value={password}
          onChangeText={onChangePassword}
          error={fieldError}
          placeholder={t('profile.devices.passwordPlaceholder')}
          secureTextEntry
          autoCapitalize='none'
          autoCorrect={false}
          autoComplete='current-password'
          textContentType='password'
          returnKeyType='done'
          style={styles.field}
          testID={`${testID}-password`}
        />
      )}
      {notice}
      <Button
        variant='danger'
        size='lg'
        onPress={onConfirm}
        loading={busy}
        disabled={(askPassword && password === '') || busy}
        style={styles.action}
        testID={`${testID}-confirm`}
      >
        {confirmLabel}
      </Button>
      <Button
        variant='outline'
        size='md'
        onPress={onCancel}
        disabled={busy}
        testID={`${testID}-cancel`}
      >
        {t('common.cancel')}
      </Button>
    </View>
  );
};

const styles = StyleSheet.create({
  step: {
    borderRadius: radius.md,
    padding: sp.md,
    marginTop: sp.sm,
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
    marginTop: sp.sm,
    gap: sp.sm,
  },
  noticeBody: {
    flex: 1,
  },
  noticeAction: {
    marginTop: sp.sm,
    alignSelf: 'flex-start',
  },
});
