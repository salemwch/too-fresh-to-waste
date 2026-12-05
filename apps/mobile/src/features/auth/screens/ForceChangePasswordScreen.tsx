/**
 * ForceChangePasswordScreen
 *
 * Hard-wall screen for admin-created accounts. The user MUST set a new password
 * before the app becomes usable. Android back button is disabled; gesture-back is
 * disabled at the navigator level (gestureEnabled: false in AuthStack).
 *
 * Flow:
 *   1. POST /auth/force-password-change  (JWT-guarded — token already in Keychain)
 *   2. Save fresh access + refresh tokens to Keychain via SecureStorage.setTokens()
 *   3. Dispatch setFlowState(AUTHENTICATED) → RootNavigator routes to MainStack
 */

import { yupResolver } from '@hookform/resolvers/yup';
import { PASSWORD_MIN_LENGTH } from '@foodwaste/shared';
import React, { useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Controller, useForm } from 'react-hook-form';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as yup from 'yup';

import { setFlowState } from '@/features/auth/store/authSlice';
import { AuthFlowState } from '@/features/auth/types';
import { useAppDispatch } from '@/hooks/redux';
import { apiClient, BackendApiResponse } from '@/services/apiClient';
import { SecureStorage } from '@/services/SecureStorage';
import { backgroundStorage } from '@/utils/backgroundStorage';
import { Logger } from '@/utils/logger';
import { passwordRule } from '@/utils/validation/schemas';
import { Text } from '@/design-system/components/atoms';
import { StatusBarProtection } from '@/design-system/components/atoms/StatusBarProtection';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { useTheme } from '@/design-system/providers';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { typographyTokens } from '@/design-system/tokens/typography';

// ─── Types ───────────────────────────────────────────────────────────────────

interface FormData {
  newPassword: string;
}

interface ForcePasswordChangeResponseData {
  accessToken: string;
  refreshToken: string;
  user: {
    _id: string;
    email: string;
    role: string;
    requiresPasswordChange: boolean;
  };
}

// ─── Component ───────────────────────────────────────────────────────────────

export default function ForceChangePasswordScreen() {
  const styles = useStyles();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  // No header: the form starts below the status bar, and the opaque band over
  // the bar (§19-E48) covers what scrolls up under it.
  const contentStyle = useMemo(
    () => [styles.container, { paddingTop: insets.top + spacingTokens.base.lg }],
    [styles.container, insets.top],
  );
  const dispatch = useAppDispatch();

  // The shared policy, as on register, reset and change password. This screen
  // asked for 8 characters and nothing else, on admin-created accounts.
  const schema = useMemo(() => yup.object({ newPassword: passwordRule(t) }), [t]);
  const {
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormData>({ resolver: yupResolver(schema) });

  // Disable Android hardware back button — this is a hard wall.
  // The navigator also sets gestureEnabled: false for iOS swipe-back.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, []);

  const onSubmit = useCallback(
    async (data: FormData) => {
      try {
        const response = await apiClient.post<BackendApiResponse<ForcePasswordChangeResponseData>>(
          '/auth/force-password-change',
          { newPassword: data.newPassword },
        );

        const { accessToken, refreshToken } = response.data.data;

        // CRITICAL: Await token storage — old tokens are revoked on success.
        // If we fire-and-forget and the app crashes before writing, the user
        // is locked out (revoked tokens + nothing in Keychain).
        await SecureStorage.setTokens(accessToken, refreshToken);

        // Non-critical metadata — fire-and-forget is acceptable here.
        backgroundStorage.execute('force-pw-change-metadata', async () => {
          // Use a standard 15-minute access token window as the backend
          // response does not include expiresIn for this endpoint.
          const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
          const expiresAt = new Date(Date.now() + ACCESS_TOKEN_TTL_MS);
          await SecureStorage.setSessionMetadata(expiresAt.toISOString(), new Date().toISOString());
        });

        Logger.info('[ForceChangePassword] Password changed - transitioning to AUTHENTICATED');

        // STATE-DRIVEN NAVIGATION: RootNavigator renders MainStack on AUTHENTICATED
        dispatch(setFlowState(AuthFlowState.AUTHENTICATED));
      } catch (error) {
        Logger.error('[ForceChangePassword] Failed to change password', {}, error as Error);
        Alert.alert(t('common.somethingWentWrong'), t('auth.changePasswordFailed'));
      }
    },
    [dispatch, t],
  );

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      testID='force-change-password'
    >
      <ScrollView
        contentContainerStyle={contentStyle}
        keyboardShouldPersistTaps='handled'
        testID='force-change-password-scroll'
      >
        <View style={styles.header}>
          <Text variant='screenTitle' style={styles.title}>
            {t('auth.forceChangeTitle')}
          </Text>
          <Text variant='body.medium' style={styles.subtitle}>
            {t('auth.forceChangeSubtitle')}
          </Text>
        </View>

        <View style={styles.form}>
          <Controller
            control={control}
            name='newPassword'
            render={({ field: { onChange, onBlur, value } }) => (
              <TextInput
                style={[styles.input, errors.newPassword != null && styles.inputError]}
                placeholder={t('auth.newPasswordPlaceholder', { min: PASSWORD_MIN_LENGTH })}
                accessibilityLabel={t('auth.a11yNewPasswordInput')}
                accessibilityHint={t('auth.a11yNewPasswordHint', { min: PASSWORD_MIN_LENGTH })}
                placeholderTextColor={colorTokens.light.onSurfaceVariant}
                secureTextEntry
                autoCapitalize='none'
                autoCorrect={false}
                onBlur={onBlur}
                onChangeText={onChange}
                value={value}
                testID='new-password-input'
              />
            )}
          />
          {errors.newPassword != null && (
            <Text variant='body.small' style={styles.errorText}>
              {errors.newPassword.message}
            </Text>
          )}

          <TouchableOpacity
            accessibilityRole='button'
            style={[styles.button, isSubmitting && styles.buttonDisabled]}
            onPress={() => {
              void handleSubmit(onSubmit)();
            }}
            disabled={isSubmitting}
            activeOpacity={0.8}
            testID='submit-button'
          >
            {isSubmitting ? (
              <ActivityIndicator color='#fff' />
            ) : (
              <Text variant='button' style={styles.buttonText}>
                {t('auth.savePassword')}
              </Text>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>
      <StatusBarProtection color={theme.colors.surface} />
    </KeyboardAvoidingView>
  );
}

// ─── Styles ──────────────────────────────────────────────────────────────────

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    flex: {
      flex: 1,
      // The theme's surface, so the band over the status bar matches it.
      backgroundColor: c.surface,
    },
    container: {
      flexGrow: 1,
      justifyContent: 'center',
      padding: 24,
    },
    header: {
      marginBottom: 32,
    },
    title: {
      color: c.primary,
      marginBottom: 8,
    },
    subtitle: {
      color: c.onSurfaceVariant,
    },
    form: {
      gap: 0,
    },
    input: {
      borderWidth: 1,
      borderColor: c.outline,
      borderRadius: 10,
      padding: 14,
      // A TextInput cannot take the Text atom: the role is spread instead.
      ...typographyTokens.styles.body.large,
      marginBottom: 8,
      backgroundColor: c.surface,
      color: c.onBackground,
    },
    inputError: {
      borderColor: c.error,
    },
    errorText: {
      color: c.error,
      marginBottom: 16,
    },
    button: {
      backgroundColor: c.primary,
      borderRadius: 12,
      padding: 16,
      alignItems: 'center',
      marginTop: 16,
    },
    buttonDisabled: {
      opacity: 0.6,
    },
    buttonText: {
      color: '#fff',
    },
  }),
);
