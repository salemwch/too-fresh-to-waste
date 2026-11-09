/**
 * MFA Verification Screen
 * Two-Factor Authentication code verification
 */

import React, { useState, useCallback, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  View,
  StyleSheet,
  ScrollView,
  TextInput,
  Pressable,
  type TextInputInstance,
  type TextInputKeyPressEvent,
} from 'react-native';

import { Button, Text, Card, Icon } from '@/design-system/components/atoms';
import { TEXT_INPUT_RESET } from '@/design-system/components/atoms/Input/textInputReset';
import { useTheme } from '@/design-system/providers';
import { useAppDispatch, useAppSelector } from '@/hooks/redux';
import { showAlert, showSuccessAlert, showErrorAlert } from '@/utils/alert';

import {
  clearError,
  setFlowState,
  verifyMFAAsync,
  selectAuthIsLoading,
  selectAuthError,
} from '../store/authSlice';
import { AuthFlowState } from '../types';
import { resolveAuthError } from '../utils/resolveAuthError';

import type {
  MFAVerificationScreenNavigationProp,
  MFAVerificationRouteProp,
} from '@/navigation/types';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { typographyTokens } from '@/design-system/tokens/typography';

const { base: sp } = spacingTokens;

interface MFAVerificationScreenProps {
  navigation: MFAVerificationScreenNavigationProp;
  route: MFAVerificationRouteProp;
}

const CODE_LENGTH = 6;

export const MFAVerificationScreen: React.FC<MFAVerificationScreenProps> = ({
  navigation,
  route,
}) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isLoading = useAppSelector(selectAuthIsLoading);
  const error = useAppSelector(selectAuthError);

  const { mfaToken } = route.params;

  // State
  const [code, setCode] = useState(['', '', '', '', '', '']);
  const [focusedIndex, setFocusedIndex] = useState(0);

  // Refs for input fields
  const inputRefs = useRef<(TextInputInstance | null)[]>([]);

  /**
   * Auto-focus first input on mount
   */
  useEffect(() => {
    inputRefs.current[0]?.focus();
  }, []);

  /**
   * Leaves the challenge for a new sign-in: the state says signed out again,
   * not MFA_REQUIRED, and no failure from here shows on Login.
   */
  const leaveForLogin = useCallback(() => {
    dispatch(clearError());
    dispatch(setFlowState(AuthFlowState.UNAUTHENTICATED));
    navigation.navigate('Login');
  }, [dispatch, navigation]);

  /**
   * Handle MFA verification
   */
  const handleVerifyMFA = useCallback(
    async (verificationCode?: string) => {
      const fullCode = verificationCode ?? code.join('');

      if (fullCode.length !== CODE_LENGTH) {
        showErrorAlert(t('mfa.invalidCodeTitle'), t('mfa.invalidCode'));
        return;
      }

      try {
        await dispatch(
          verifyMFAAsync({
            mfaToken,
            code: fullCode,
          }),
        ).unwrap();

        showSuccessAlert(t('mfa.successTitle'), t('mfa.successMessage'));
      } catch (err: unknown) {
        // verifyMFAAsync rejects with a key (or the backend's own sentence)
        // and the backend code as `type`.
        const failure = (err ?? {}) as { message?: unknown; type?: unknown };
        const errorMessage =
          resolveAuthError(t, typeof failure.message === 'string' ? failure.message : undefined) ??
          t('mfa.invalidVerification');

        if (failure.type === 'VERIFICATION_SESSION_EXPIRED') {
          // Expired, used or locked: no code can fix it, so the only way on
          // is a new sign-in, offered without the "are you sure" step.
          showAlert(
            t('mfa.verifyFailedTitle'),
            errorMessage,
            [{ text: t('mfa.signInAgain'), onPress: leaveForLogin }],
            { type: 'error', cancelable: false },
          );
          return;
        }

        showErrorAlert(t('mfa.verifyFailedTitle'), errorMessage);

        // Clear code and focus first input
        setCode(['', '', '', '', '', '']);
        inputRefs.current[0]?.focus();
      }
    },
    [code, dispatch, leaveForLogin, mfaToken, t],
  );

  /**
   * Handle code change
   */
  const handleCodeChange = useCallback(
    (value: string, index: number) => {
      // Only allow digits
      if (value.length > 0 && !/^\d+$/.test(value)) {
        return;
      }

      const newCode = [...code];
      newCode[index] = value;
      setCode(newCode);

      // Auto-focus next input
      if (value.length > 0 && index < CODE_LENGTH - 1) {
        inputRefs.current[index + 1]?.focus();
      }

      // Auto-submit when all fields are filled
      if (index === CODE_LENGTH - 1 && value.length > 0) {
        const fullCode = newCode.join('');
        if (fullCode.length === CODE_LENGTH) {
          void handleVerifyMFA(fullCode);
        }
      }
    },
    [code, handleVerifyMFA],
  );

  /**
   * Handle backspace
   */
  const handleKeyPress = useCallback(
    (e: TextInputKeyPressEvent, index: number) => {
      if (e.nativeEvent.key === 'Backspace' && code[index] === '' && index > 0) {
        inputRefs.current[index - 1]?.focus();
      }
    },
    [code],
  );

  /**
   * Handle manual submit
   */
  const handleSubmit = useCallback(() => {
    void handleVerifyMFA();
  }, [handleVerifyMFA]);

  /**
   * Clear code
   */
  const handleClear = useCallback(() => {
    setCode(['', '', '', '', '', '']);
    inputRefs.current[0]?.focus();
  }, []);

  /**
   * Navigate back to login
   */
  const handleBackToLogin = useCallback(() => {
    showAlert(
      t('mfa.cancelTitle'),
      t('mfa.cancelMessage'),
      [
        { text: t('common.no'), style: 'cancel' },
        {
          text: t('common.yes'),
          style: 'destructive',
          onPress: leaveForLogin,
        },
      ],
      { type: 'warning' },
    );
  }, [leaveForLogin, t]);

  // Check if code is complete
  const isCodeComplete = code.every(digit => digit !== '');
  const hasErrorMessage = error != null && error.length > 0;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps='handled'
        showsVerticalScrollIndicator={false}
      >
        <Card style={styles.card}>
          {/* Icon */}
          <View style={styles.iconContainer}>
            <View style={[styles.iconCircle, { backgroundColor: theme.colors.primaryContainer }]}>
              <Icon
                name='shield-checkmark'
                family='Ionicons'
                size={56}
                color={theme.colors.primary}
              />
            </View>
          </View>

          {/* Title */}
          <Text variant='screenTitle' align='center' style={styles.title}>
            {t('mfa.title')}
          </Text>

          {/* Description */}
          <Text variant='body.medium' color='secondary' align='center' style={styles.description}>
            {t('mfa.description')}
          </Text>

          {/* Error Banner */}
          {hasErrorMessage && (
            <View style={[styles.errorBanner, { backgroundColor: theme.colors.errorContainer }]}>
              <Text variant='body.small' style={{ color: theme.colors.onErrorContainer }}>
                {resolveAuthError(t, error)}
              </Text>
            </View>
          )}

          {/* Code Input Fields */}
          <View style={styles.codeContainer}>
            {code.map((digit, index) => (
              <TextInput
                accessibilityLabel={t('auth.a11yOtpInput')}
                accessibilityHint={t('auth.a11yOtpInputHint')}
                key={index}
                ref={ref => {
                  inputRefs.current[index] = ref;
                }}
                style={[
                  styles.codeInput,
                  {
                    backgroundColor: theme.colors.surfaceContainer,
                    borderColor:
                      focusedIndex === index ? theme.colors.primary : theme.colors.outline,
                    color: theme.colors.onSurface,
                  },
                  focusedIndex === index && styles.codeInputFocused,
                ]}
                value={digit}
                onChangeText={value => handleCodeChange(value, index)}
                onKeyPress={e => handleKeyPress(e, index)}
                onFocus={() => setFocusedIndex(index)}
                keyboardType='number-pad'
                maxLength={1}
                selectTextOnFocus
                editable={!isLoading}
                testID={`mfa-code-input-${index}`}
              />
            ))}
          </View>

          {/* Action Buttons */}
          <View style={styles.actions}>
            {/* Submit Button */}
            <Button
              variant='primary'
              size='lg'
              onPress={handleSubmit}
              loading={isLoading}
              disabled={isLoading || !isCodeComplete}
              style={styles.submitButton}
              testID='mfa-submit-button'
            >
              {t('mfa.verifyCode')}
            </Button>

            {/* Clear Button */}
            <Button
              variant='ghost'
              size='md'
              onPress={handleClear}
              disabled={isLoading || code.every(d => d === '')}
              style={styles.clearButton}
            >
              {t('mfa.clearCode')}
            </Button>
          </View>

          {/* Help Info */}
          <View style={[styles.helpContainer, { borderTopColor: theme.colors.outlineVariant }]}>
            <Icon
              name='help-circle-outline'
              family='Ionicons'
              size={20}
              color={theme.colors.onSurfaceVariant}
            />
            <View style={styles.helpTextContainer}>
              <Text variant='label.medium' color='secondary' style={styles.helpTitle}>
                {t('mfa.helpTitle')}
              </Text>
              <Text variant='body.small' color='secondary' style={styles.helpText}>
                {t('mfa.helpTips')}
              </Text>
            </View>
          </View>

          {/* Divider */}
          <View style={styles.divider}>
            <View style={[styles.dividerLine, { backgroundColor: theme.colors.outlineVariant }]} />
          </View>

          {/* Back to Login */}
          <Pressable
            accessibilityRole='button'
            style={styles.backToLoginContainer}
            onPress={handleBackToLogin}
            disabled={isLoading}
          >
            <Icon name='arrow-back' family='Ionicons' size={20} color={theme.colors.primary} />
            <Text
              variant='body.small'
              color='primary'
              weight='medium'
              style={styles.backToLoginText}
            >
              {t('mfa.backToLogin')}
            </Text>
          </Pressable>
        </Card>

        {/* Security Notice */}
        <View style={styles.securityNotice}>
          <Icon
            name='lock-closed'
            family='Ionicons'
            size={16}
            color={theme.colors.onSurfaceVariant}
          />
          <Text variant='body.small' color='secondary' style={styles.securityText}>
            {t('mfa.securityNote')}
          </Text>
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    padding: 24,
    justifyContent: 'center',
  },
  card: {
    padding: 32,
  },
  iconContainer: {
    alignItems: 'center',
    marginBottom: 24,
  },
  iconCircle: {
    width: 100,
    height: 100,
    borderRadius: 50,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    marginBottom: sp[3],
  },
  description: {
    marginBottom: 32,
  },
  errorBanner: {
    padding: sp[3],
    borderRadius: 8,
    marginBottom: 24,
  },
  codeContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 32,
  },
  codeInput: {
    width: 48,
    height: 56,
    borderRadius: 12,
    borderWidth: 2,
    // One code digit: the stat role, spread because a TextInput cannot take
    // the Text atom.
    ...typographyTokens.styles.role.stat,
    ...TEXT_INPUT_RESET,
    textAlign: 'center',
  },
  codeInputFocused: {
    borderWidth: 2,
  },
  actions: {
    marginBottom: 24,
  },
  submitButton: {
    marginBottom: 8,
  },
  clearButton: {
    marginTop: 4,
  },
  helpContainer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingTop: 24,
    paddingBottom: 24,
    borderTopWidth: 1,
  },
  helpTextContainer: {
    flex: 1,
    marginStart: sp[3],
  },
  helpTitle: {
    marginBottom: 8,
  },
  helpText: {},
  divider: {
    marginBottom: 16,
  },
  dividerLine: {
    height: 1,
  },
  backToLoginContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  backToLoginText: {
    marginStart: 8,
  },
  securityNotice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginTop: 24,
    paddingHorizontal: 8,
  },
  securityText: {
    flex: 1,
    marginStart: 8,
  },
});
