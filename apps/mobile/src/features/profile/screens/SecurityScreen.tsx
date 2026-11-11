/**
 * Security Screen
 * The password change (local accounts), two-step verification
 * (TwoStepSection) and the signed-in devices (SignedInDevicesSection), each
 * for every account.
 */

import { yupResolver } from '@hookform/resolvers/yup';
import { useMutation } from '@tanstack/react-query';
import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Controller, useForm } from 'react-hook-form';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import * as yup from 'yup';

import type { Translate } from '@/i18n/translate';

import { Text, Button, Card, Input, Icon } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { useCurrentUser } from '@/features/auth/hooks/useCurrentUser';
import { logoutAsync } from '@/features/auth/store/authSlice';
import { SignedInDevicesSection } from '@/features/profile/components/SignedInDevicesSection';
import { TwoStepSection } from '@/features/profile/components/TwoStepSection';
import { userService } from '@/features/profile/services/userService';
import { useAppDispatch } from '@/hooks/redux';
import { passwordHint, passwordRule } from '@/utils/validation/schemas';

import type { MainStackParamList } from '@/navigation/types';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type SecurityScreenNavigationProp = NativeStackNavigationProp<MainStackParamList, 'Security'>;

interface SecurityScreenProps {
  navigation: SecurityScreenNavigationProp;
}

interface PasswordFormValues {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Validation schema
// ─────────────────────────────────────────────────────────────────────────────

// The new password follows the same shared policy as register and reset. This
// screen used to accept 8 characters while reset demanded 12, so one account
// had two password rules depending on which screen the user was on.
const createSchema = (t: Translate) =>
  yup.object({
    currentPassword: yup.string().required(t('validation.currentPasswordRequired', {})),
    newPassword: passwordRule(t),
    confirmPassword: yup
      .string()
      .required(t('validation.confirmPasswordRequired', {}))
      .oneOf([yup.ref('newPassword')], t('validation.passwordsMismatch', {})),
  });

// ─────────────────────────────────────────────────────────────────────────────
// Sign-in providers
// Brand names are not translated. Every non-local provider is listed, so a
// Facebook or Apple user is not told their account is managed by Google.
// ─────────────────────────────────────────────────────────────────────────────

type ExternalProvider = 'google' | 'facebook' | 'apple';

const PROVIDER_DISPLAY: Readonly<Record<ExternalProvider, { name: string; icon: string }>> =
  Object.freeze({
    google: { name: 'Google', icon: 'logo-google' },
    facebook: { name: 'Facebook', icon: 'logo-facebook' },
    apple: { name: 'Apple', icon: 'logo-apple' },
  });

// ─────────────────────────────────────────────────────────────────────────────
// Error parser
// Handles structured backend errors like PASSWORD_REUSE_VIOLATION
// ─────────────────────────────────────────────────────────────────────────────

function parseServerError(error: unknown, fallbackMessage: string): string {
  const axiosError = error as { response?: { data?: { message?: unknown } } };
  const raw = axiosError?.response?.data?.message;

  // Structured error: { message: string, type: string, ... }
  if (raw !== null && raw !== undefined && typeof raw === 'object') {
    const structured = raw as { message?: string };
    if (typeof structured.message === 'string') return structured.message;
  }

  // Plain string message
  if (typeof raw === 'string') return raw;

  // Fallback
  const fallback = error as Error;
  return fallback?.message || fallbackMessage;
}

// ─────────────────────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────────────────────

export const SecurityScreen: React.FC<SecurityScreenProps> = ({ navigation }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  // Display only — freshness matters here (a password change on another
  // device should reflect), and useCurrentUser falls back to the restored
  // identity so this is never empty for a signed-in user.
  const { user } = useCurrentUser();
  const provider =
    user?.authProvider !== undefined && user.authProvider !== 'local'
      ? PROVIDER_DISPLAY[user.authProvider]
      : null;
  const isOAuthAccount = provider !== null;
  // Re-authentication asks for the password from the start only for an
  // account known to be local. Any other (a social account, or a stored user
  // with no authProvider, which the server reads as local) confirms first and
  // gets the field when the server answers CURRENT_PASSWORD_INCORRECT, so a
  // passwordless account is never made to type text the server ignores.
  const passwordExpected = user?.authProvider === 'local';
  const schema = useMemo(() => createSchema(t), [t]);
  const unavailablePlaceholder = provider
    ? t('profile.securityScreen.notAvailableFor', { provider: provider.name })
    : '';
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const dispatch = useAppDispatch();

  // RECENT_SIGN_IN_REQUIRED from two-step setup: the profile's sign-out;
  // RootNavigator then shows sign-in. A failed logout still clears the session.
  const handleSignInAgain = useCallback(() => {
    void dispatch(logoutAsync({}));
  }, [dispatch]);

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<PasswordFormValues>({
    resolver: yupResolver(schema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });

  const { mutate: updatePassword, isPending } = useMutation({
    mutationFn: (values: PasswordFormValues) =>
      userService.updatePassword(values.currentPassword, values.newPassword),
    onSuccess: () => {
      reset();
      navigation.goBack();
    },
    onError: (error: unknown) => {
      setServerError(parseServerError(error, t('profile.securityScreen.updateFailed')));
    },
  });

  const onSubmit = useCallback(
    (values: PasswordFormValues) => {
      setServerError(null);
      updatePassword(values);
    },
    [updatePassword],
  );

  const handleSubmitEditing = useCallback(() => {
    void handleSubmit(onSubmit)();
  }, [handleSubmit, onSubmit]);

  const handleSavePress = useCallback(() => {
    void handleSubmit(onSubmit)();
  }, [handleSubmit, onSubmit]);

  return (
    <KeyboardAvoidingView
      // iOS does not resize the window for the keyboard: without this the
      // password fields of the two-step and devices steps sit under it.
      // Android resizes on its own (adjustResize), so nothing is added there.
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      testID='security-keyboard-avoiding'
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps='handled'
        showsVerticalScrollIndicator={false}
      >
        <Card style={styles.card}>
          <Text variant='sectionTitle' style={styles.sectionTitle}>
            {t('profile.securityScreen.title')}
          </Text>
          <Text variant='body.medium' color='secondary' style={styles.subtitle}>
            {provider
              ? t('profile.securityScreen.oauthSubtitle', { provider: provider.name })
              : t('profile.securityScreen.subtitle')}
          </Text>

          {provider && (
            <View
              style={[
                styles.oauthInfoBox,
                {
                  backgroundColor: theme.colors.surfaceVariant,
                  borderColor: theme.colors.outlineVariant,
                },
              ]}
            >
              <Icon
                name={provider.icon}
                family='Ionicons'
                size={20}
                color={theme.colors.onSurfaceVariant}
              />
              <View style={styles.oauthInfoContent}>
                <Text variant='body.medium' weight='medium'>
                  {t('profile.securityScreen.oauthSignedIn', { provider: provider.name })}
                </Text>
                <Text variant='body.small' color='secondary' style={styles.oauthInfoDescription}>
                  {t('profile.securityScreen.oauthDescription', { provider: provider.name })}
                </Text>
              </View>
            </View>
          )}

          {/* Current Password */}
          <Controller
            control={control}
            name='currentPassword'
            render={({ field: { onChange, onBlur, value } }) => (
              <Input
                label={t('profile.currentPassword')}
                value={value}
                onChangeText={text => {
                  onChange(text);
                  setServerError(null);
                }}
                onBlur={onBlur}
                error={errors.currentPassword?.message}
                placeholder={
                  isOAuthAccount
                    ? unavailablePlaceholder
                    : t('profile.securityScreen.currentPlaceholder')
                }
                secureTextEntry={!showCurrent}
                autoCapitalize='none'
                autoCorrect={false}
                returnKeyType='next'
                rightIcon={showCurrent ? 'eye-off-outline' : 'eye-outline'}
                rightIconFamily='Ionicons'
                onRightIconPress={() => setShowCurrent(v => !v)}
                disabled={isOAuthAccount}
                style={styles.input}
              />
            )}
          />

          {/* New Password */}
          <Controller
            control={control}
            name='newPassword'
            render={({ field: { onChange, onBlur, value } }) => (
              <Input
                label={t('auth.newPassword')}
                value={value}
                onChangeText={text => {
                  onChange(text);
                  setServerError(null);
                }}
                onBlur={onBlur}
                error={errors.newPassword?.message}
                placeholder={
                  isOAuthAccount
                    ? unavailablePlaceholder
                    : t('profile.securityScreen.newPlaceholder')
                }
                secureTextEntry={!showNew}
                autoCapitalize='none'
                autoCorrect={false}
                returnKeyType='next'
                rightIcon={showNew ? 'eye-off-outline' : 'eye-outline'}
                rightIconFamily='Ionicons'
                onRightIconPress={() => setShowNew(v => !v)}
                disabled={isOAuthAccount}
                style={styles.input}
              />
            )}
          />

          {/* Confirm Password */}
          <Controller
            control={control}
            name='confirmPassword'
            render={({ field: { onChange, onBlur, value } }) => (
              <Input
                label={t('auth.confirmPassword')}
                value={value}
                onChangeText={text => {
                  onChange(text);
                  setServerError(null);
                }}
                onBlur={onBlur}
                error={errors.confirmPassword?.message}
                placeholder={
                  isOAuthAccount
                    ? unavailablePlaceholder
                    : t('profile.securityScreen.confirmPlaceholder')
                }
                secureTextEntry={!showConfirm}
                autoCapitalize='none'
                autoCorrect={false}
                returnKeyType='done'
                rightIcon={showConfirm ? 'eye-off-outline' : 'eye-outline'}
                rightIconFamily='Ionicons'
                onRightIconPress={() => setShowConfirm(v => !v)}
                onSubmitEditing={handleSubmitEditing}
                disabled={isOAuthAccount}
                style={styles.input}
              />
            )}
          />

          {/* Password requirements hint — only for local accounts */}
          {!isOAuthAccount && (
            <View style={[styles.hintBox, { backgroundColor: theme.colors.surfaceVariant }]}>
              <Icon
                name='information-circle-outline'
                family='Ionicons'
                size={16}
                color={theme.colors.onSurfaceVariant}
              />
              <Text variant='body.small' color='secondary' style={styles.hintText}>
                {passwordHint(t)}
              </Text>
            </View>
          )}

          {/* Inline server error — only for local accounts */}
          {!isOAuthAccount && serverError !== null && (
            <View
              style={[
                styles.errorBox,
                {
                  backgroundColor: theme.colors.errorContainer,
                  borderColor: theme.colors.error,
                },
              ]}
            >
              <Icon
                name='alert-circle-outline'
                family='Ionicons'
                size={16}
                color={theme.colors.onErrorContainer}
              />
              <Text
                variant='body.small'
                style={[styles.errorText, { color: theme.colors.onErrorContainer }]}
              >
                {serverError}
              </Text>
            </View>
          )}

          {/* Actions */}
          {!isOAuthAccount && (
            <Button
              variant='primary'
              size='lg'
              onPress={handleSavePress}
              loading={isPending}
              disabled={!isDirty || isPending}
              style={styles.saveButton}
            >
              {t('profile.saveChanges')}
            </Button>
          )}

          <Button
            variant='outline'
            size='md'
            onPress={() => navigation.goBack()}
            disabled={isPending}
          >
            {isOAuthAccount ? t('common.goBack') : t('common.cancel')}
          </Button>
        </Card>

        <Card style={[styles.card, styles.sectionCard]}>
          <TwoStepSection passwordExpected={passwordExpected} onSignInAgain={handleSignInAgain} />
        </Card>

        <Card style={[styles.card, styles.sectionCard]}>
          <SignedInDevicesSection
            passwordExpected={passwordExpected}
            onSignInAgain={handleSignInAgain}
          />
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Styles
// ─────────────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  card: {
    padding: sp[5],
  },
  sectionCard: {
    marginTop: sp.md,
  },
  sectionTitle: {
    marginBottom: 4,
  },
  subtitle: {
    marginBottom: 24,
  },
  oauthInfoBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderRadius: 12,
    borderWidth: 1,
    padding: 16,
    marginBottom: 24,
    gap: sp[3],
  },
  oauthInfoContent: {
    flex: 1,
  },
  oauthInfoDescription: {
    marginTop: 4,
  },
  input: {
    marginBottom: 16,
  },
  hintBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 8,
    padding: sp[3],
    marginBottom: 16,
    gap: 8,
  },
  hintText: {
    flex: 1,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderRadius: 8,
    borderWidth: 1,
    padding: sp[3],
    marginBottom: 16,
    gap: 8,
  },
  errorText: {
    flex: 1,
  },
  saveButton: {
    marginBottom: sp[3],
  },
});
