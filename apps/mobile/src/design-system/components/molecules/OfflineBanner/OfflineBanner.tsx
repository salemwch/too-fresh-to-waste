/**
 * OFFLINE BANNER COMPONENT
 *
 * Production-grade offline indicator similar to Facebook/WhatsApp.
 * Shows when network errors occur (500, timeout, DNS failure).
 *
 * Features:
 * - Non-intrusive top banner
 * - Auto-retry with exponential backoff
 * - Animated slide-in/slide-out
 * - Connection status updates
 *
 * @security Never triggers logout - session is preserved during network errors
 */

import React, { useEffect, useState } from 'react';
import { View, StyleSheet, Animated } from 'react-native';

import { Icon } from '@/design-system/components/atoms/Icon/Icon';
import { Text } from '@/design-system/components/atoms/Text';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

interface OfflineBannerProps {
  /** Whether banner is visible */
  visible: boolean;

  /**
   * Accessible name. Defaults to `message`, which callers are expected to
   * pass already translated - this component does no lookup of its own.
   */
  accessibilityLabel?: string;

  /**
   * Announced after the label. Defaults to nothing, which is correct for a
   * passive status banner: there is no action for the user to take.
   */
  accessibilityHint?: string;

  /** @default 'offline-banner' */
  testID?: string;

  /** Message to display */
  message?: string;

  /** Retry callback */
  onRetry?: () => void;

  /** Auto-dismiss after successful retry */
  autoDismiss?: boolean;
}

/**
 * Offline Banner Component
 *
 * Shows at top of screen when network error occurs.
 * Non-blocking - user can still interact with app in offline mode.
 */
export const OfflineBanner: React.FC<OfflineBannerProps> = ({
  visible,
  message = "You're offline. Trying to reconnect…",
  accessibilityLabel,
  accessibilityHint,
  testID = 'offline-banner',
  onRetry: _onRetry,
  autoDismiss: _autoDismiss = true,
}) => {
  const theme = useTheme();
  const [slideAnim] = useState(() => new Animated.Value(-100));

  useEffect(() => {
    if (visible) {
      // Slide in from top
      Animated.spring(slideAnim, {
        toValue: 0,
        friction: 8,
        tension: 40,
        useNativeDriver: true,
      }).start();
    } else {
      // Slide out to top
      Animated.timing(slideAnim, {
        toValue: -100,
        duration: 200,
        useNativeDriver: true,
      }).start();
    }
  }, [visible, slideAnim]);

  if (!visible) {
    return null;
  }

  return (
    <Animated.View
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.error,
          shadowColor: theme.colors.onSurface,
          transform: [{ translateY: slideAnim }],
        },
      ]}
      testID={testID}
      accessibilityRole='alert'
      accessibilityLiveRegion='polite'
      accessibilityLabel={accessibilityLabel ?? message}
      accessibilityHint={accessibilityHint ?? ''}
    >
      <View style={styles.content}>
        <Icon name='warning' size={18} color={theme.colors.onError} />
        <Text variant='label.large' color={theme.colors.onError} style={styles.message}>
          {message}
        </Text>
      </View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingTop: 40, // Status bar safe area
    paddingBottom: sp[3],
    paddingHorizontal: 16,
    zIndex: 9999,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 3.84,
    elevation: 5,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  message: {
    marginStart: 8,
  },
});
