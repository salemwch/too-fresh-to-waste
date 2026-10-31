/**
 * OTP Input Component
 * Six-digit verification code input with auto-focus and paste support
 */

import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Animated,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  type TextInputInstance,
  type TextInputKeyPressEvent,
} from 'react-native';

import { useTheme } from '@/design-system/providers';

import { TEXT_INPUT_RESET } from '../../atoms/Input/textInputReset';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { typographyTokens } from '@/design-system/tokens/typography';

const { base: sp } = spacingTokens;

interface OTPInputProps {
  length?: number;
  value: string;
  onChange: (value: string) => void;
  error?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
}

export const OTPInput = memo<OTPInputProps>(
  ({ length = 6, value, onChange, error = false, disabled = false, autoFocus = false }) => {
    const { t } = useTranslation();
    const theme = useTheme();
    const inputRefs = useRef<(TextInputInstance | null)[]>([]);
    const [focusedIndex, setFocusedIndex] = useState<number | null>(autoFocus ? 0 : null);

    // Shake animation for error
    const [shakeAnimation] = useState(() => new Animated.Value(0));

    useEffect(() => {
      if (!error) return;

      // damping alone selects Animated's physics-based spring, whose remaining
      // defaults (stiffness 100, mass 1) are the same ones Reanimated's
      // withSpring used — so the shake keeps its original feel.
      const shakeTo = (toValue: number) =>
        Animated.spring(shakeAnimation, {
          toValue,
          damping: 5,
          useNativeDriver: true,
        });

      const sequence = Animated.sequence([
        shakeTo(-10),
        shakeTo(10),
        shakeTo(-10),
        shakeTo(10),
        shakeTo(0),
      ]);

      sequence.start();
      // Stop if `error` clears or the component unmounts mid-shake, otherwise the
      // remaining springs keep running against an unmounted view.
      return () => sequence.stop();
    }, [error, shakeAnimation]);

    const containerAnimatedStyle = { transform: [{ translateX: shakeAnimation }] };

    // Auto-focus first input on mount
    useEffect(() => {
      if (autoFocus && inputRefs.current[0]) {
        setTimeout(() => {
          inputRefs.current[0]?.focus();
        }, 300);
      }
    }, [autoFocus]);

    const handleChangeText = useCallback(
      (text: string, index: number) => {
        // Handle paste
        if (text.length > 1) {
          const pastedCode = text.slice(0, length);
          onChange(pastedCode);

          // Focus last input or blur if complete
          if (pastedCode.length === length) {
            Keyboard.dismiss();
          } else {
            const nextIndex = Math.min(pastedCode.length, length - 1);
            inputRefs.current[nextIndex]?.focus();
          }
          return;
        }

        // Single digit input
        const newValue = value.split('');
        newValue[index] = text;
        const newCode = newValue.join('');
        onChange(newCode);

        // Auto-focus next input
        if (text && index < length - 1) {
          inputRefs.current[index + 1]?.focus();
        }

        // Dismiss keyboard when complete
        if (text && index === length - 1) {
          Keyboard.dismiss();
        }
      },
      [value, onChange, length],
    );

    const handleKeyPress = useCallback(
      (e: TextInputKeyPressEvent, index: number) => {
        if (e.nativeEvent.key === 'Backspace' && !value[index] && index > 0) {
          inputRefs.current[index - 1]?.focus();
        }
      },
      [value],
    );

    const handleFocus = useCallback((index: number) => {
      setFocusedIndex(index);
    }, []);

    const handleBlur = useCallback(() => {
      setFocusedIndex(null);
    }, []);

    const handleBoxPress = useCallback(
      (index: number) => {
        if (!disabled) {
          inputRefs.current[index]?.focus();
        }
      },
      [disabled],
    );

    return (
      <Animated.View style={[styles.container, containerAnimatedStyle]}>
        {Array.from({ length }).map((_, index) => {
          const isActive = focusedIndex === index;
          const isFilled = !!value[index];
          const borderColor = error
            ? theme.colors.error
            : isActive
              ? theme.colors.primary
              : isFilled
                ? theme.colors.primary
                : theme.colors.outline;
          const inputContainerDynamicStyle = {
            borderColor,
            borderWidth: isActive ? 2 : 1,
            backgroundColor: disabled
              ? theme.colors.surfaceVariant
              : isActive
                ? theme.colors.primaryContainer
                : theme.colors.surface,
          };
          const inputTextStyle = {
            color: disabled ? theme.colors.onSurfaceVariant : theme.colors.onSurface,
          };

          return (
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={t('auth.a11yDigitPosition', {
                position: index + 1,
                total: length,
              })}
              accessibilityHint={t('auth.a11yFocusDigit')}
              key={index}
              onPress={() => handleBoxPress(index)}
              style={[styles.inputContainer, inputContainerDynamicStyle]}
            >
              <TextInput
                accessibilityLabel={t('auth.a11yDigitInput', {
                  position: index + 1,
                  total: length,
                })}
                accessibilityHint={t('auth.a11yEnterDigit')}
                ref={ref => {
                  inputRefs.current[index] = ref;
                }}
                style={[styles.input, inputTextStyle]}
                value={value[index] ?? ''}
                onChangeText={text => handleChangeText(text, index)}
                onKeyPress={e => handleKeyPress(e, index)}
                onFocus={() => handleFocus(index)}
                onBlur={handleBlur}
                keyboardType='number-pad'
                maxLength={1}
                selectTextOnFocus
                editable={!disabled}
                textContentType='oneTimeCode'
                autoComplete={Platform.OS === 'android' ? 'sms-otp' : 'one-time-code'}
              />
            </Pressable>
          );
        })}
      </Animated.View>
    );
  },
);

OTPInput.displayName = 'OTPInput';

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: sp[3],
  },
  inputContainer: {
    width: 48,
    height: 56,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  // A TextInput cannot be the Text atom, so the role is spread: one digit of
  // a code is a headline figure (DESIGN.md §3.5), tabular like every number.
  input: {
    ...typographyTokens.styles.role.stat,
    ...TEXT_INPUT_RESET,
    textAlign: 'center',
    width: '100%',
    height: '100%',
  },
});
