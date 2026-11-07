/**
 * Register Screen
 * New user registration with full validation
 */

// Note: Using bracket notation due to TypeScript's noPropertyAccessFromIndexSignature rule

import { yupResolver } from '@hookform/resolvers/yup';
import Icon from '@react-native-vector-icons/ionicons';
import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useForm, Controller } from 'react-hook-form';
import { View, StyleSheet, Pressable, Linking, type ScrollViewInstance } from 'react-native';

import { Button, Input, Text } from '@/design-system/components/atoms';
import { PasswordRuleChips } from '@/design-system/components/molecules';
import { useTheme } from '@/design-system/providers';
import { useAppDispatch, useAppSelector } from '@/hooks/redux';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { useIsKeyboardShown } from '@/hooks/useIsKeyboardShown';
import { Logger } from '@/utils/logger';
import { resolveAuthError } from '../utils/resolveAuthError';
import {
  registerFieldErrors,
  type RegisterFailure,
  type RegisterField,
} from '../utils/registerErrors';
import {
  createRegisterMobileSchema,
  PASSWORD_CHIP_ERROR_TYPES,
  type RegisterMobileFormData,
} from '@/utils/validation/schemas';

import { AUTH_FIELD_STYLE, AUTH_LABEL_STYLE, AuthHeroLayout } from '../components/AuthHeroLayout';
import { GoogleSignInButton } from '../components/GoogleSignInButton';
import { registerAsync, clearError } from '../store/authSlice';
import { UserRole } from '../types';

import type { RegisterRequest, RegisterResponse } from '../types';
import type { RegisterScreenNavigationProp } from '@/navigation/types';
import type { RouteProp } from '@react-navigation/native';
import type { AuthStackParamList } from '@/navigation/types';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

interface RegisterScreenProps {
  navigation: RegisterScreenNavigationProp;
  route: RouteProp<AuthStackParamList, 'Register'>;
}

export const RegisterScreen: React.FC<RegisterScreenProps> = ({ navigation, route }) => {
  const referralCode = route.params?.referralCode;
  const theme = useTheme();
  const { t } = useTranslation();
  const registerMobileSchema = useMemo(() => createRegisterMobileSchema(t), [t]);
  const dispatch = useAppDispatch();

  useEffect(() => {
    Logger.info('[RegisterScreen] Mounted', {
      referralCode: referralCode ?? 'NONE',
      allParams: JSON.stringify(route.params ?? {}),
    });
  }, [referralCode, route.params]);

  // Memoized selector to prevent unnecessary re-renders
  // Only re-render when isLoading or error actually changes
  const authState = useAppSelector(
    state => ({ isLoading: state.auth.isLoading, error: state.auth.error }),
    (left, right) => left.isLoading === right.isLoading && left.error === right.error,
  );
  const { isLoading, error } = authState;

  // React Hook Form setup with Yup validation
  const {
    control,
    handleSubmit,
    formState: { errors: formErrors },
    watch,
    setError,
  } = useForm<RegisterMobileFormData>({
    resolver: yupResolver(registerMobileSchema),
    mode: 'onBlur', // Validate on blur for better UX
    defaultValues: {
      firstName: '',
      email: '',
      password: '',
    },
  });

  // Watch password for strength indicator
  const password = watch('password');
  const email = watch('email');
  const firstName = watch('firstName');

  // Show password toggles
  const [showPassword, setShowPassword] = useState(false);

  // Password validity state (from PasswordRuleChips, i.e. usePasswordRules)
  const [isPasswordValid, setIsPasswordValid] = useState(false);

  // Track if global error banner is dismissed
  const [isGlobalErrorDismissed, setIsGlobalErrorDismissed] = useState(false);

  // Track if component is mounted to prevent state updates after unmount
  const isMountedRef = useRef(true);

  // Clear Redux error on component unmount (but not for field-level errors)
  useEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;

      // Only clear global errors, not field-level errors
      // Field-level errors are handled by local state
      if (typeof error === 'string' && error.trim() !== '') {
        dispatch(clearError());
      }
    };
  }, [dispatch, error]);

  // Reset dismissed state when error changes
  useEffect(() => {
    setIsGlobalErrorDismissed(false);
  }, [error]);

  /**
   * Handle form submission (React Hook Form automatically validates)
   */
  const onSubmit = useCallback(
    async (formData: RegisterMobileFormData) => {
      // Additional check: password rules (from PasswordRuleChips)
      if (!isPasswordValid) {
        setError('password', {
          type: 'manual',
          message: t('register.passwordSecurityRequirements'),
        });
        return;
      }

      try {
        // Phone number removed - will be collected when placing first order
        // Role hardcoded to 'consumer' - merchants register via website
        const registerData: RegisterRequest = {
          email: formData.email.trim().toLowerCase(),
          password: formData.password,
          firstName: formData.firstName.trim(),
          role: UserRole.CONSUMER,
          ...(referralCode ? { referralCode } : {}),
        };

        Logger.info('[RegisterScreen] Submitting registration', {
          referralCode: registerData.referralCode ?? 'NOT_INCLUDED',
          email: registerData.email,
        });

        const dispatchResult = await dispatch(registerAsync(registerData));

        if (dispatchResult.type.endsWith('/rejected')) {
          if (!isMountedRef.current) return;
          // Inline errors come from the backend, already translated, routed by
          // code. A failure with no field is in the Redux banner (authSlice).
          const failure = (dispatchResult.payload ?? {}) as RegisterFailure;
          Object.entries(registerFieldErrors(failure)).forEach(([field, message]) => {
            setError(field as RegisterField, { type: 'manual', message });
          });
          return;
        }

        const result = dispatchResult.payload as RegisterResponse;

        // Imperative navigation after the async operation; Redux still records
        // flowState and pendingVerificationEmail for deep links and restoration.
        navigation.navigate('VerifyEmail', {
          email: result.user.email ?? registerData.email,
        });
      } catch (err: unknown) {
        // dispatch() resolves on a rejected thunk, so only a programming error
        // reaches here. Log it; the user sees the generic banner.
        Logger.error('[RegisterScreen] Unexpected registration failure', undefined, err as Error);
      }
    },
    [isPasswordValid, setError, dispatch, navigation, isMountedRef, referralCode, t],
  );

  /**
   * Navigate to login screen
   * Uses replace() instead of goBack() to handle both scenarios:
   * 1. User came from WelcomeScreen (via replace) - no screen to go back to
   * 2. User came from LoginScreen (via navigate) - Login already in stack
   * replace() works correctly in both cases by ensuring Login is the current screen
   */
  const handleNavigateToLogin = useCallback(() => {
    navigation.replace('Login');
  }, [navigation]);

  /**
   * Back only when there is a screen to return to. Register is also reached by
   * `replace` from the welcome screen, where the old header's back button
   * called goBack() on an empty stack and did nothing.
   */
  const canGoBack = navigation.canGoBack();
  const handleBack = useCallback(() => navigation.goBack(), [navigation]);

  /*
   * Password is the last field, and its rules sit under it. Android scrolls only
   * far enough to show the focused field, which left the rules under the
   * keyboard (seen on the OPPO), so the sheet scrolls to its end once the field
   * has focus with the keyboard up.
   */
  const sheetRef = useRef<ScrollViewInstance>(null);
  const isKeyboardShown = useIsKeyboardShown();
  const [isPasswordFocused, setIsPasswordFocused] = useState(false);
  const passwordError = formErrors.password?.message;
  /*
   * The chips under the field already say which rule is missing, so a rule
   * error shows as the red border only, not as a second line of red text.
   */
  const passwordErrorText = PASSWORD_CHIP_ERROR_TYPES.has(formErrors.password?.type ?? '')
    ? undefined
    : passwordError;
  useEffect(() => {
    if (isKeyboardShown && isPasswordFocused) {
      sheetRef.current?.scrollToEnd({ animated: true });
    }
    // password and passwordError: what is under the field changes as the user
    // types (a guard chip) or submits (an error), and that has to stay in view.
  }, [isKeyboardShown, isPasswordFocused, password, passwordError]);

  // Server switches (useFeatureFlags): the API refuses either way; this only
  // stops offering what is off. Last known value, else on, when unreadable.
  const { newSignups, googleSignIn, googleSignup } = useFeatureFlags();
  const offerGoogle = googleSignIn && googleSignup;

  /** Stable, so the rule checks are not recomputed on every keystroke elsewhere. */
  const passwordContext = useMemo(() => ({ email, firstName }), [email, firstName]);

  return (
    <AuthHeroLayout
      ref={sheetRef}
      headlineLine1={t('auth.heroSignUpLine1')}
      headlineLine2={t('auth.heroSignUpLine2')}
      title={t('register.title')}
      {...(canGoBack ? { onBack: handleBack } : {})}
      testID='register-layout'
    >
      {/* Global error message from Redux - dismissable banner */}
      {error !== undefined &&
        error !== '' &&
        error.trim() !== '' &&
        // authSlice only sets a global error when no field owns it.
        !isGlobalErrorDismissed && (
          <View style={[styles.errorBanner, { backgroundColor: theme.colors.errorContainer }]}>
            <Icon
              name='alert-circle'
              size={20}
              color={theme.colors.onErrorContainer}
              style={styles.errorIcon}
            />
            <Text
              variant='body.small'
              style={[styles.errorBannerText, { color: theme.colors.onErrorContainer }]}
            >
              {resolveAuthError(t, error)}
            </Text>
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={t('register.dismissError')}
              accessibilityHint={t('auth.a11yCloseError')}
              onPress={() => {
                setIsGlobalErrorDismissed(true);
                dispatch(clearError());
              }}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Icon name='close' size={20} color={theme.colors.onErrorContainer} />
            </Pressable>
          </View>
        )}

      {!newSignups ? (
        // FEATURE_NEW_SIGNUPS off: no form to fill in for nothing. Signing in still works.
        <Text variant='body.medium' style={styles.pausedText} testID='register-paused'>
          {t('register.signupsPaused')}
        </Text>
      ) : (
        <>
          {offerGoogle ? (
            <>
              {/* Google first: social sign-in is where most consumer sign-ups come from */}
              <GoogleSignInButton referralCode={referralCode} />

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

          {/* First name only: the last name is not asked (.claude/work/signup-first-name-only.md) */}
          <Controller
            control={control}
            name='firstName'
            render={({ field: { onChange, onBlur, value } }) => (
              <Input
                label={t('register.firstNameLabel')}
                placeholder={t('register.firstNamePlaceholder')}
                value={value}
                onChangeText={onChange}
                onBlur={onBlur}
                autoCapitalize='words'
                autoCorrect={false}
                autoComplete='given-name'
                textContentType='givenName'
                hasError={!!formErrors.firstName}
                errorText={formErrors.firstName?.message}
                editable={!isLoading}
                inputContainerStyle={AUTH_FIELD_STYLE}
                labelStyle={AUTH_LABEL_STYLE}
                testID='register-firstName-input'
              />
            )}
          />

          {/* Email Input */}
          <Controller
            control={control}
            name='email'
            render={({ field: { onChange, onBlur, value } }) => (
              <Input
                label={t('register.emailLabel')}
                placeholder={t('register.emailPlaceholder')}
                value={value}
                onChangeText={onChange}
                onBlur={onBlur}
                keyboardType='email-address'
                autoCapitalize='none'
                autoCorrect={false}
                autoComplete='email'
                textContentType='emailAddress'
                leftIcon='mail-outline'
                leftIconFamily='Ionicons'
                hasError={!!formErrors.email}
                errorText={formErrors.email?.message}
                editable={!isLoading}
                inputContainerStyle={AUTH_FIELD_STYLE}
                labelStyle={AUTH_LABEL_STYLE}
                testID='register-email-input'
              />
            )}
          />

          {/* Password Input */}
          <Controller
            control={control}
            name='password'
            render={({ field: { onChange, onBlur, value } }) => (
              <Input
                label={t('register.passwordLabel')}
                placeholder={t('register.passwordPlaceholder')}
                value={value}
                onChangeText={onChange}
                onBlur={onBlur}
                secureTextEntry={!showPassword}
                autoCapitalize='none'
                autoCorrect={false}
                autoComplete='password-new'
                textContentType='newPassword'
                leftIcon='lock-closed-outline'
                leftIconFamily='Ionicons'
                rightIcon={showPassword ? 'eye-off-outline' : 'eye-outline'}
                rightIconFamily='Ionicons'
                onRightIconPress={() => setShowPassword(!showPassword)}
                onFocusChange={setIsPasswordFocused}
                hasError={!!formErrors.password}
                errorText={passwordErrorText}
                editable={!isLoading}
                inputContainerStyle={AUTH_FIELD_STYLE}
                labelStyle={AUTH_LABEL_STYLE}
                testID='register-password-input'
              />
            )}
          />

          {/* Password rules under the field, replacing the pop-up panel (§19-E40) */}
          <PasswordRuleChips
            password={password}
            context={passwordContext}
            onValidityChange={setIsPasswordValid}
            testID='register-password-rules'
          />

          {/* Register Button */}
          <Button
            variant='primary'
            size='lg'
            onPress={() => {
              void handleSubmit(onSubmit)();
            }}
            loading={isLoading}
            disabled={isLoading}
            shape='pill'
            testID='register-submit-button'
          >
            {t('auth.signUp')}
          </Button>

          {/* Terms and Privacy Policy - Automatic Acceptance */}
          <Text variant='label.small' color='secondary' style={styles.termsText}>
            {t('register.termsPrefix')}{' '}
            <Text
              variant='label.small'
              weight='semibold'
              style={{ color: theme.colors.primary }}
              onPress={() => {
                void Linking.openURL('https://toofreshtowaste.com/en/terms-and-conditions');
              }}
            >
              {t('register.terms')}
            </Text>
            {' ' + t('register.and') + ' '}
            <Text
              variant='label.small'
              weight='semibold'
              style={{ color: theme.colors.primary }}
              onPress={() => {
                void Linking.openURL('https://toofreshtowaste.com/en/privacy-policy');
              }}
            >
              {t('register.privacyPolicy')}
            </Text>
          </Text>
        </>
      )}

      {/* Login Link */}
      <View style={styles.loginContainer}>
        <Text variant='body.medium' color={theme.colors.onSurfaceVariant}>
          {t('auth.hasAccount')}{' '}
        </Text>
        <Pressable accessibilityRole='button' onPress={handleNavigateToLogin} disabled={isLoading}>
          <Text
            variant='body.medium'
            color={theme.colors.primary}
            weight='semibold'
            style={[styles.signInText, { textDecorationColor: theme.colors.primary }]}
          >
            {t('auth.signIn')}
          </Text>
        </Pressable>
      </View>
    </AuthHeroLayout>
  );
};

const styles = StyleSheet.create({
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: sp[3],
    borderRadius: spacingTokens.radius.md,
    borderStartWidth: 4,
  },
  errorIcon: {
    marginEnd: sp.sm,
  },
  errorBannerText: {
    flex: 1,
  },
  divider: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  dividerLine: {
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
    height: 1,
  },
  dividerText: {
    flexShrink: 0,
    marginHorizontal: sp.md,
  },
  pausedText: {
    textAlign: 'center',
    paddingHorizontal: sp.xs,
  },
  termsText: {
    textAlign: 'center',
    paddingHorizontal: sp.xs,
  },
  loginContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  signInText: {
    textDecorationLine: 'underline',
    // textDecorationColor is set inline using theme.colors.primary for dynamic theming
  },
});
