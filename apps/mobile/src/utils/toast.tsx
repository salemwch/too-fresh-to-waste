/**
 * Toasts, per DESIGN.md §13.10: bottom-centre on mobile, a success gone after
 * 4 s, an error kept until the user closes it, with a close button.
 *
 * Placement lives on the one `<Toast>` root (`ToastHost`, mounted in App);
 * timing in utils/toastTiming. `toastPolicy.test.ts` fails on any
 * `Toast.show` that sets its own placement, an error that hides by itself, or
 * a success with its own time.
 */

import Icon from '@react-native-vector-icons/ionicons';
import React, { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Toast from 'react-native-toast-message';

import i18n from '@/i18n';

import type { ToastConfig, ToastConfigParams } from 'react-native-toast-message';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { typographyTokens } from '@/design-system/tokens/typography';
import { toastBottomOffset } from '@/utils/toastPlacement';
import { ERROR_TOAST_STAYS, SUCCESS_TOAST_MS } from '@/utils/toastTiming';

const { base: sp } = spacingTokens;

type ToastRenderProps = ToastConfigParams<unknown>;
type ToastKind = 'success' | 'error' | 'info' | 'warning';

const TOAST_COLORS = {
  surface: colorTokens.base.neutral[0],
  shadow: colorTokens.base.neutral[1000],
  success: colorTokens.base.success[500],
  error: colorTokens.base.error[500],
  info: colorTokens.base.info[500],
  warning: colorTokens.base.warning[500],
  textPrimary: colorTokens.base.neutral[900],
  textSecondary: colorTokens.base.neutral[700],
} as const;

const KIND = {
  success: { icon: 'checkmark-circle', label: 'common.a11ySuccessToast' },
  error: { icon: 'close-circle', label: 'common.a11yErrorToast' },
  info: { icon: 'information-circle', label: 'common.a11yInfoToast' },
  warning: { icon: 'warning', label: 'common.a11yWarningToast' },
} as const;

/** The close button's icon, and the reach that brings its target to 44 pt. */
const CLOSE_ICON = 20;
const CLOSE_HIT_SLOP = sp.sm;

interface ToastCardProps extends ToastRenderProps {
  kind: ToastKind;
}

function ToastCard({ kind, text1, text2, onPress }: ToastCardProps): React.JSX.Element {
  const isError = kind === 'error';

  // The live region below announces on Android; iOS has none, so say it.
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const spoken = [text1, text2].filter(Boolean).join('. ');
    if (spoken) AccessibilityInfo.announceForAccessibility(spoken);
  }, [text1, text2]);

  return (
    <Pressable
      testID='toast-card'
      accessibilityRole='button'
      accessibilityLabel={i18n.t(KIND[kind].label)}
      accessibilityHint={i18n.t('common.a11yDismissToast')}
      accessibilityLiveRegion={isError ? 'assertive' : 'polite'}
      onPress={onPress}
      style={[styles.containerBase, { borderStartColor: TOAST_COLORS[kind] }]}
    >
      <View style={styles.iconContainer}>
        <Icon name={KIND[kind].icon} size={24} color={TOAST_COLORS[kind]} />
      </View>
      <View style={styles.textContainer}>
        <Text style={styles.text1}>{text1}</Text>
        {text2 ? <Text style={styles.text2}>{text2}</Text> : null}
      </View>
      {isError ? (
        <Pressable
          accessibilityRole='button'
          accessibilityLabel={i18n.t('common.close')}
          accessibilityHint={i18n.t('common.a11yCloseToastHint')}
          hitSlop={CLOSE_HIT_SLOP}
          onPress={() => {
            Toast.hide();
          }}
          style={styles.closeButton}
        >
          <Icon name='close' size={CLOSE_ICON} color={TOAST_COLORS.textSecondary} />
        </Pressable>
      ) : null}
    </Pressable>
  );
}

export const toastConfig: ToastConfig = {
  success: (props: ToastRenderProps) => <ToastCard kind='success' {...props} />,
  error: (props: ToastRenderProps) => <ToastCard kind='error' {...props} />,
  info: (props: ToastRenderProps) => <ToastCard kind='info' {...props} />,
  warning: (props: ToastRenderProps) => <ToastCard kind='warning' {...props} />,
};

/** The open keyboard's height on Android; 0 on iOS, where the library handles it. */
function useAndroidKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const show = Keyboard.addListener('keyboardDidShow', event => {
      setHeight(event.endCoordinates.height);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setHeight(0);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}

/**
 * The app's one `<Toast>` root: every toast at the bottom, clear of the
 * floating tab bar or the keyboard (utils/toastPlacement). A toast already on
 * screen keeps the place it opened at.
 */
export function ToastHost(): React.JSX.Element {
  const { bottom } = useSafeAreaInsets();
  const keyboardHeight = useAndroidKeyboardHeight();
  return (
    <Toast
      config={toastConfig}
      position='bottom'
      bottomOffset={toastBottomOffset(bottom, keyboardHeight)}
    />
  );
}

const styles = StyleSheet.create({
  containerBase: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: TOAST_COLORS.surface,
    paddingHorizontal: 16,
    paddingVertical: sp[3],
    borderRadius: 12,
    borderStartWidth: 4,
    shadowColor: TOAST_COLORS.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 4,
    minWidth: 280,
    maxWidth: 340,
  },
  iconContainer: {
    marginEnd: sp[3],
  },
  textContainer: {
    flex: 1,
  },
  closeButton: {
    marginStart: sp.sm,
    padding: sp.xs,
  },
  // Type by role (DESIGN.md §3.4), spread: the toast renders from the
  // library's config and keeps its module graph free of the Text atom.
  text1: {
    ...typographyTokens.styles.label.large,
    color: TOAST_COLORS.textPrimary,
    marginBottom: 2,
  },
  text2: {
    ...typographyTokens.styles.body.small,
    color: TOAST_COLORS.textSecondary,
  },
});

/** A success: gone after 4 s (DESIGN.md §13.10). */
export const showSuccessToast = (message: string, description?: string) => {
  Toast.show({
    type: 'success',
    text1: message,
    ...(description && { text2: description }),
    visibilityTime: SUCCESS_TOAST_MS,
  });
};

/** An error: stays until the user closes it (DESIGN.md §13.10). */
export const showErrorToast = (message: string, description?: string) => {
  Toast.show({
    type: 'error',
    text1: message,
    ...(description && { text2: description }),
    ...ERROR_TOAST_STAYS,
  });
};

/** Information. DESIGN.md sets no time for it; 3 s, as before. */
export const showInfoToast = (message: string, description?: string) => {
  Toast.show({
    type: 'info',
    text1: message,
    ...(description && { text2: description }),
    visibilityTime: 3000,
  });
};
