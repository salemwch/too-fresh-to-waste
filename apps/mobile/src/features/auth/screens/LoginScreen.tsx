/**
 * Login Screen
 * User authentication with email/password, MFA support, and remember me
 */

import { yupResolver } from '@hookform/resolvers/yup';
import React, { useState, useCallback, useEffect, useEffectEvent, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useForm, Controller } from 'react-hook-form';
import { View, StyleSheet, Pressable } from 'react-native';

import { Input, Text, Icon } from '@/design-system/components/atoms';
import {
  ResendVerificationModal,
  AccountLockedModal,
  MorphingButton,
} from '@/design-system/components/molecules';
import { useTheme } from '@/design-system/providers';
import { useAppDispatch, useAppSelector } from '@/hooks/redux';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { getErrorMessage } from '@/utils/errorHandler';
import { Logger } from '@/utils/logger';
import { showInfoToast, showSuccessToast } from '@/utils/toast';
import { createLoginSchema, type LoginFormData } from '@/utils/validation/schemas';

import { AUTH_FIELD_STYLE, AUTH_LABEL_STYLE, AuthHeroLayout } from '../components/AuthHeroLayout';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import { authService } from '../services/authService';
import { loginFailureOutcome } from '../utils/loginFailure';
import {
  loginAsync,
  clearError,
  selectAuthIsLoading,
  selectAuthError,
  selectAuthFlowState,
} from '../store/authSlice';
import { AuthFlowState } from '../types';
import { resolveAuthError } from '../utils/resolveAuthError';

import type { LoginScreenNavigationProp } from '@/navigation/types';
import type { TextInputInstance } from 'react-native';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

interface LoginScreenProps {
  navigation: LoginScreenNavigationProp;
}

/**
 * Parse backend validation errors from NestJS class-validator
 * Backend returns: { message: { message: [{ property: 'email', constraints: {...} }] } }
 */
interface BackendValidationError {
  property: string;
  constraints: Record<string, string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

const isBackendValidationError = (value: unknown): value is BackendValidationError =>
  isRecord(value) &&
  typeof value['property'] === 'string' &&
  isRecord(value['constraints']) &&
  Object.values(value['constraints']).every(constraint => typeof constraint === 'string');

function parseBackendValidationError(error: unknown): Record<string, string> | null {
  try {
    // Handle nested message structure from backend
    let errorData: unknown = error;
    if (
      isRecord(error) &&
      'response' in error &&
      isRecord(error['response']) &&
      'data' in error['response']
    ) {
      errorData = (error['response'] as { data: unknown }).data;
    }
    let validationErrors: BackendValidationError[] = [];

    // Try to extract validation errors from various backend response formats
    if (
      isRecord(errorData) &&
      'message' in errorData &&
      isRecord(errorData['message']) &&
      Array.isArray(errorData['message']['message'])
    ) {
      validationErrors = errorData['message']['message'].filter(isBackendValidationError);
    } else if (
      isRecord(errorData) &&
      'message' in errorData &&
      Array.isArray(errorData['message'])
    ) {
      validationErrors = errorData['message'].filter(isBackendValidationError);
    }

    // Convert to field-message map
    if (validationErrors.length > 0) {
      const fieldErrors: Record<string, string> = {};
      validationErrors.forEach(err => {
        if (err.property != null && err.constraints != null) {
          // Get first constraint message
          const firstConstraint = Object.values(err.constraints)[0];
          if (firstConstraint !== null && firstConstraint !== undefined && firstConstraint !== '') {
            fieldErrors[err.property] = firstConstraint;
          }
        }
      });
      return Object.keys(fieldErrors).length > 0 ? fieldErrors : null;
    }

    return null;
  } catch {
    return null;
  }
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ navigation }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const { googleSignIn } = useFeatureFlags();
  const loginSchema = useMemo(() => createLoginSchema(t), [t]);
  const dispatch = useAppDispatch();
  const isLoading = useAppSelector(selectAuthIsLoading);
  const rawError = useAppSelector(selectAuthError);

  // `state.auth.error` carries either a backend sentence or an i18n key (see
  // resolveAuthError). Resolving here rather than in the thunk keeps the text
  // following a live language change, since `t` is re-created on switch.
  const error = useMemo(() => resolveAuthError(t, rawError), [t, rawError]);

  // React Hook Form setup with Yup validation
  const {
    control,
    handleSubmit,
    formState: { errors: formErrors },
    watch,
    setError,
  } = useForm<LoginFormData>({
    resolver: yupResolver(loginSchema),
    mode: 'onBlur', // Validate on blur for better UX (matches RegisterScreen)
    defaultValues: {
      email: '',
      password: '',
      rememberMe: true,
    },
  });

  // Watch email for resend verification functionality
  const email = watch('email');

  // Ref for password field — used to focus it when user submits email
  const passwordRef = useRef<TextInputInstance>(null);

  // Show password toggle
  const [showPassword, setShowPassword] = useState(false);

  // Resend verification modal state
  const [showResendModal, setShowResendModal] = useState(false);

  // Email verification state
  const [isEmailUnverified, setIsEmailUnverified] = useState(false);
  /** The last failed sign-in was EMAIL_NOT_VERIFIED - decided by code, never by text. */
  const [offerResend, setOfferResend] = useState(false);
  const [resendingEmail, setResendingEmail] = useState(false);
  const [resendSuccess, setResendSuccess] = useState(false);
  const [resendError, setResendError] = useState<string | null>(null);

  // Account lockout state
  const [showLockedModal, setShowLockedModal] = useState(false);
  const [blockedUntil, setBlockedUntil] = useState<string | Date | null>(null);

  // Login success — drives MorphingButton success animation before nav transition
  const [loginSuccess, setLoginSuccess] = useState(false);
  const unverifiedBadgeStyle = {
    backgroundColor: theme.colors.errorContainer,
    borderColor: theme.colors.error,
    shadowColor: theme.colors.onSurface,
  };
  const errorBannerStyle = {
    backgroundColor: theme.colors.errorContainer,
    borderColor: theme.colors.error,
  };
  const resendSectionStyle = {
    borderTopColor: theme.colors.outlineVariant,
  };
  const successBannerStyle = {
    backgroundColor: theme.colors.primaryContainer,
    borderColor: theme.colors.success,
  };

  /**
   * Clear error on component mount
   */
  useEffect(() => {
    dispatch(clearError());
  }, [dispatch]);

  /**
   * A session that ended on its own (a refresh the server refused) is not
   * something the user got wrong, so it is a short info toast that leaves on
   * its own, said once per ending, never the red box kept for a failed sign-in.
   */
  const flowState = useAppSelector(selectAuthFlowState);
  // An Effect Event, so a language change does not say it a second time.
  const tellSessionEnded = useEffectEvent(() => {
    showInfoToast(t('auth.sessionEndedTitle'), t('auth.sessionEndedBody'));
  });
  useEffect(() => {
    if (flowState === AuthFlowState.SESSION_EXPIRED) tellSessionEnded();
  }, [flowState]);

  /**
   * Detect if login error is due to unverified email
   */
  // By code: the message is translated, so matching "verify your email" only
  // ever worked in English.
  useEffect(() => {
    if (offerResend) {
      setIsEmailUnverified(true);
    } else {
      setIsEmailUnverified(false);
      setResendSuccess(false);
      setResendError(null);
    }
  }, [offerResend]);

  /**
   * Handle form submission (React Hook Form automatically validates)
   */
  const onSubmit = useCallback(
    async (formData: LoginFormData) => {
      setOfferResend(false);
      try {
        const result = await dispatch(
          loginAsync({
            email: formData.email.trim().toLowerCase(),
            password: formData.password,
            rememberMe: formData.rememberMe ?? false,
          }),
        ).unwrap();

        if (
          result.requiresMFA === true &&
          typeof result.mfaToken === 'string' &&
          result.mfaToken.trim() !== ''
        ) {
          navigation.navigate('MFAVerification', {
            mfaToken: result.mfaToken,
            userId: result.user.userId,
          });
          return;
        }

        // State-driven: RootNavigator switches to MainStack on AUTHENTICATED
        setLoginSuccess(true);
        showSuccessToast(
          result.user.firstName
            ? t('auth.welcomeBackMessage', { name: result.user.firstName }) + ' 🎉'
            : t('auth.welcomeMessage') + ' 🎉',
        );
      } catch (err: unknown) {
        Logger.error('Login error', undefined, err instanceof Error ? err : undefined);
        const outcome = loginFailureOutcome(err);
        setOfferResend(outcome.kind === 'banner' && outcome.offerResend);

        if (outcome.kind === 'locked') {
          setBlockedUntil(outcome.blockedUntil);
          setShowLockedModal(true);
          dispatch(clearError());
          return;
        }

        if (outcome.kind === 'field') {
          setError(outcome.field, { type: 'manual', message: outcome.message });
          dispatch(clearError());
          return;
        }

        // Field-level validation errors, already translated by the backend
        // (Accept-Language).
        if (outcome.kind === 'fields') {
          for (const { field, message } of outcome.errors) {
            setError(field, { type: 'manual', message });
          }
          dispatch(clearError());
          return;
        }

        // Legacy fallback: parse raw backend validation response
        const fieldErrors = parseBackendValidationError(err);
        if (fieldErrors) {
          Object.entries(fieldErrors)
            .filter(([field]) => field === 'email' || field === 'password')
            .forEach(([field, message]) => {
              setError(field as 'email' | 'password', { type: 'manual', message });
            });
          dispatch(clearError());
        }
      }
    },
    [dispatch, navigation, setError, t],
  );

  /**
   * Navigate to Register screen
   */
  const handleNavigateToRegister = useCallback(() => {
    navigation.navigate('Register');
  }, [navigation]);

  /**
   * Navigate to Forgot Password screen
   */
  const handleNavigateToForgotPassword = useCallback(() => {
    navigation.navigate('ForgotPassword');
  }, [navigation]);

  /**
   * Resend verification email
   */
  const handleResendVerificationEmail = useCallback(async () => {
    if (!email || resendingEmail) return;

    try {
      setResendingEmail(true);
      setResendError(null);
      setResendSuccess(false);

      await authService.resendVerificationEmail(email.trim().toLowerCase());

      setResendSuccess(true);
      setResendError(null);

      // Auto-hide success message after 5 seconds
      setTimeout(() => {
        setResendSuccess(false);
      }, 5000);
    } catch (err: unknown) {
      const errorMessage = getErrorMessage(err, t('verifyEmail.failedToResend'));
      setResendError(errorMessage);
      setResendSuccess(false);
    } finally {
      setResendingEmail(false);
    }
  }, [email, resendingEmail, t]);

  /**
   * Handle resend verification from modal
   */
  const handleResendFromModal = useCallback(async (emailAddress: string) => {
    await authService.resendVerificationEmail(emailAddress.trim().toLowerCase());
  }, []);

  /**
   * Handle successful verification email send from modal
   */
  const handleResendSuccess = useCallback(
    (emailAddress: string) => {
      setShowResendModal(false);
      navigation.navigate('VerifyEmail', { email: emailAddress });
    },
    [navigation],
  );

  return (
    <>
      <AuthHeroLayout
        headlineLine1={t('auth.heroSignInLine1')}
        headlineLine2={t('auth.heroSignInLine2')}
        title={t('auth.welcomeBack')}
        testID='login-layout'
      >
        {/* Unverified email badge */}
        {isEmailUnverified && email ? (
          <View style={[styles.badge, unverifiedBadgeStyle]}>
            <Icon name='close-circle' family='Ionicons' size='sm' color={theme.colors.error} />
            <Text variant='label.small' weight='semibold' style={{ color: theme.colors.error }}>
              {t('auth.unverified')}
            </Text>
          </View>
        ) : null}

        {/* FEATURE_GOOGLE_SIGN_IN off hides it (useFeatureFlags); the API refuses either way. */}
        {googleSignIn ? (
          <>
            {/* Google first: social sign-in is where most consumer sign-ups come from */}
            <GoogleSignInButton />

            <View style={styles.divider}>
              <View
                style={[styles.dividerLine, { backgroundColor: theme.colors.outlineVariant }]}
              />
              <Text variant='body.small' color='secondary' style={styles.dividerText}>
                {t('auth.orWithEmail')}
              </Text>
              <View
                style={[styles.dividerLine, { backgroundColor: theme.colors.outlineVariant }]}
              />
            </View>
          </>
        ) : null}

        {/* Global error message from Redux - Displays specific error from backend */}
        {error !== null && error !== undefined && (
          <View style={[styles.errorBanner, errorBannerStyle]}>
            <View style={styles.errorBannerContent}>
              <Icon
                name='alert-circle-outline'
                family='Ionicons'
                size='md'
                color={theme.colors.error}
              />
              <Text
                variant='body.small'
                weight='medium'
                style={[styles.errorText, { color: theme.colors.onErrorContainer }]}
              >
                {error}
              </Text>
            </View>

            {/* Resend Verification Email Button (only for unverified email errors) */}
            {isEmailUnverified && email && (
              <View style={[styles.resendSection, resendSectionStyle]}>
                <Text variant='body.small' color='secondary' style={styles.resendPrompt}>
                  {t('auth.didntReceiveEmail')}
                </Text>
                <Pressable
                  accessibilityRole='button'
                  accessibilityLabel={t('auth.a11yResendVerification')}
                  accessibilityHint={t('auth.a11yResendVerificationHint')}
                  onPress={() => {
                    void handleResendVerificationEmail();
                  }}
                  disabled={resendingEmail}
                  style={styles.resendButton}
                >
                  <Text
                    variant='body.small'
                    weight='semibold'
                    style={{
                      color: resendingEmail ? theme.colors.outlineVariant : theme.colors.primary,
                    }}
                  >
                    {resendingEmail ? t('auth.sending') : t('auth.resendVerificationEmail')}
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        )}

        {/* Success Message for Resent Email */}
        {resendSuccess && (
          <View style={[styles.successBanner, successBannerStyle]}>
            <Icon
              name='checkmark-circle-outline'
              family='Ionicons'
              size='md'
              color={theme.colors.primary}
            />
            <Text
              variant='body.small'
              weight='medium'
              style={[styles.successText, { color: theme.colors.onPrimaryContainer }]}
            >
              {t('auth.verificationEmailSent')}
            </Text>
          </View>
        )}

        {/* Error Message for Resend Failure */}
        {typeof resendError === 'string' && resendError.trim() !== '' && (
          <View style={[styles.errorBanner, errorBannerStyle]}>
            <View style={styles.errorBannerContent}>
              <Icon
                name='alert-circle-outline'
                family='Ionicons'
                size='md'
                color={theme.colors.error}
              />
              <Text
                variant='body.small'
                weight='medium'
                style={[styles.errorText, { color: theme.colors.onErrorContainer }]}
              >
                {resendError}
              </Text>
            </View>
          </View>
        )}

        {/* Email Input */}
        <Controller
          control={control}
          name='email'
          render={({ field: { onChange, onBlur, value } }) => (
            <Input
              label={t('auth.emailLabel')}
              placeholder={t('auth.emailPlaceholder')}
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              keyboardType='email-address'
              autoCapitalize='none'
              autoCorrect={false}
              autoComplete='email'
              textContentType='emailAddress'
              returnKeyType='next'
              onSubmitEditing={() => passwordRef.current?.focus()}
              leftIcon={<Icon name='mail-outline' family='Ionicons' size='md' />}
              hasError={!!formErrors.email}
              errorText={formErrors.email?.message}
              editable={!isLoading}
              inputContainerStyle={AUTH_FIELD_STYLE}
              labelStyle={AUTH_LABEL_STYLE}
              testID='login-email-input'
              fullWidth
            />
          )}
        />

        {/* Password Input */}
        <Controller
          control={control}
          name='password'
          render={({ field: { onChange, onBlur, value } }) => (
            <Input
              ref={passwordRef}
              label={t('auth.passwordLabel')}
              placeholder={t('auth.passwordPlaceholder')}
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              secureTextEntry={!showPassword}
              autoCapitalize='none'
              autoCorrect={false}
              autoComplete='password'
              textContentType='password'
              returnKeyType='done'
              onSubmitEditing={() => {
                void handleSubmit(onSubmit)();
              }}
              leftIcon={<Icon name='lock-closed-outline' family='Ionicons' size='md' />}
              rightIcon={
                <Pressable
                  accessibilityRole='button'
                  accessibilityLabel={
                    showPassword ? t('auth.a11yHidePassword') : t('auth.a11yShowPassword')
                  }
                  accessibilityHint={
                    showPassword ? t('auth.a11yHidePasswordHint') : t('auth.a11yShowPasswordHint')
                  }
                  onPress={() => setShowPassword(!showPassword)}
                >
                  <Icon
                    name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                    family='Ionicons'
                    size='md'
                  />
                </Pressable>
              }
              hasError={!!formErrors.password}
              errorText={formErrors.password?.message}
              editable={!isLoading}
              inputContainerStyle={AUTH_FIELD_STYLE}
              labelStyle={AUTH_LABEL_STYLE}
              testID='login-password-input'
              fullWidth
            />
          )}
        />

        {/* Remember Me & Forgot Password Row */}
        <Controller
          control={control}
          name='rememberMe'
          render={({ field: { onChange, value } }) => (
            <View style={styles.optionsRow}>
              <Pressable
                accessibilityRole='checkbox'
                accessibilityLabel={t('auth.a11yRememberMe')}
                accessibilityHint={t('auth.a11yRememberMeHint')}
                accessibilityState={{ checked: value === true }}
                style={styles.rememberMeContainer}
                onPress={() => onChange(!value)}
                disabled={isLoading}
              >
                <View
                  style={[
                    styles.checkbox,
                    {
                      borderColor: theme.colors.outline,
                      backgroundColor: value === true ? theme.colors.primary : theme.colors.surface,
                    },
                  ]}
                >
                  {value === true && (
                    <Icon
                      name='checkmark'
                      family='Ionicons'
                      size={14}
                      color={theme.colors.onPrimary}
                    />
                  )}
                </View>
                <Text variant='body.small' color='secondary' style={styles.rememberMeLabel}>
                  {t('auth.rememberMe')}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole='button'
                onPress={handleNavigateToForgotPassword}
                disabled={isLoading}
              >
                <Text
                  variant='body.small'
                  color='primary'
                  weight='medium'
                  style={styles.forgotPasswordLabel}
                >
                  {t('auth.forgotPassword')}
                </Text>
              </Pressable>
            </View>
          )}
        />

        {/* Login Button */}
        <MorphingButton
          label={t('auth.signIn')}
          successLabel={t('auth.welcomeMessage')}
          loading={isLoading}
          success={loginSuccess}
          onPress={() => {
            void handleSubmit(onSubmit)();
          }}
          shape='pill'
          testID='login-submit-button'
        />

        {/* Register Link */}
        <View style={styles.linkRow}>
          <Text variant='body.medium' color={theme.colors.onSurfaceVariant}>
            {t('auth.noAccount')}{' '}
          </Text>
          <Pressable
            accessibilityRole='button'
            onPress={handleNavigateToRegister}
            disabled={isLoading}
          >
            <Text
              variant='body.medium'
              color={theme.colors.primary}
              weight='semibold'
              style={[styles.linkText, { textDecorationColor: theme.colors.primary }]}
            >
              {t('auth.signUp')}
            </Text>
          </Pressable>
        </View>

        {/* Resend Verification Link */}
        <View style={styles.linkRow}>
          <Text variant='body.small' color={theme.colors.onSurfaceVariant}>
            {t('auth.needVerifyEmail')}{' '}
          </Text>
          <Pressable
            accessibilityRole='button'
            onPress={() => setShowResendModal(true)}
            disabled={isLoading}
          >
            <Text
              variant='body.small'
              color={theme.colors.primary}
              weight='semibold'
              style={[styles.linkText, { textDecorationColor: theme.colors.primary }]}
            >
              {t('auth.resendLink')}
            </Text>
          </Pressable>
        </View>

        {/* Terms of Service */}
        <Text variant='body.small' color='secondary' align='center' style={styles.terms}>
          {t('auth.termsSignIn')}
        </Text>
      </AuthHeroLayout>

      {/* Resend Verification Modal */}
      <ResendVerificationModal
        visible={showResendModal}
        onDismiss={() => setShowResendModal(false)}
        onSuccess={handleResendSuccess}
        onSendVerification={handleResendFromModal}
      />

      {/* Account Locked Modal */}
      {blockedUntil !== null && blockedUntil !== undefined && (
        <AccountLockedModal
          visible={showLockedModal}
          blockedUntil={blockedUntil}
          onDismiss={() => {
            setShowLockedModal(false);
            setBlockedUntil(null);
          }}
          onPasswordReset={handleNavigateToForgotPassword}
        />
      )}
    </>
  );
};

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: sp.xs,
    paddingHorizontal: sp.sm,
    paddingVertical: sp.xs,
    borderRadius: spacingTokens.radius.lg,
    borderWidth: 1,
  },
  errorBanner: {
    padding: sp[3],
    borderRadius: spacingTokens.radius.md,
    borderWidth: 1,
  },
  errorBannerContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
  },
  errorText: {
    flex: 1,
  },
  resendSection: {
    marginTop: sp[3],
    paddingTop: sp[3],
    borderTopWidth: 1,
    alignItems: 'center',
  },
  resendPrompt: {
    marginBottom: sp.xs,
  },
  resendButton: {
    paddingVertical: sp.xs,
  },
  successBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    padding: sp[3],
    borderRadius: spacingTokens.radius.md,
    borderWidth: 1,
  },
  successText: {
    flex: 1,
  },
  optionsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    // The two controls stack instead of eating each other once either label
    // outgrows half the row.
    flexWrap: 'wrap',
    rowGap: sp.sm,
    columnGap: sp.sm,
  },
  rememberMeContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
  },
  rememberMeLabel: {
    flexShrink: 1,
  },
  forgotPasswordLabel: {
    flexShrink: 1,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: spacingTokens.radius.sm,
    borderWidth: 2,
    marginEnd: sp.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  divider: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  dividerLine: {
    // flexShrink so the rules yield to the label, not the other way round.
    // With flex: 1 on both rules and nothing on the label, "OR" was squeezed
    // to "O" at 1.3x.
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
    height: 1,
  },
  dividerText: {
    flexShrink: 0,
    marginHorizontal: sp.md,
  },
  linkRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    flexWrap: 'wrap',
    columnGap: sp.xs,
  },
  linkText: {
    textDecorationLine: 'underline',
  },
  terms: {
    paddingHorizontal: sp.sm,
  },
});
