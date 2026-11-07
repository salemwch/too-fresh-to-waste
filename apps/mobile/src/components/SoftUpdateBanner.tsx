import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Pressable } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/design-system/providers';
import { Text, Icon } from '@/design-system/components/atoms';

/** A newer build on Play, its background download, or the download done. */
export type SoftUpdateState = 'optional' | 'downloading' | 'ready';

interface SoftUpdateBannerProps {
  visible: boolean;
  state: SoftUpdateState;
  /** optional: starts the background download. */
  onUpdate: () => void;
  /** ready: installs it (Play restarts the app). */
  onInstall: () => void;
  onDismiss: () => void;
}

const MESSAGE_KEY = {
  optional: 'update.softMessage',
  downloading: 'update.downloadingMessage',
  ready: 'update.readyMessage',
} as const;

export const SoftUpdateBanner = memo<SoftUpdateBannerProps>(
  ({ visible, state, onUpdate, onInstall, onDismiss }) => {
    const theme = useTheme();
    const { t } = useTranslation();
    const insets = useSafeAreaInsets();

    if (!visible) return null;

    const action =
      state === 'optional'
        ? { label: t('update.softButton'), onPress: onUpdate }
        : state === 'ready'
          ? { label: t('update.restartButton'), onPress: onInstall }
          : null;

    return (
      <View
        style={[
          styles.container,
          {
            backgroundColor: theme.colors.primaryContainer,
            paddingTop: insets.top + 4,
          },
        ]}
      >
        <View style={styles.content}>
          <Icon name='arrow-up-circle' family='Ionicons' size='sm' color={theme.colors.primary} />
          <Text variant='body.small' weight='medium' style={styles.text} numberOfLines={1}>
            {t(MESSAGE_KEY[state])}
          </Text>
          {action ? (
            <Pressable onPress={action.onPress} hitSlop={8} accessibilityRole='button'>
              <Text variant='label.medium' weight='semibold' color='primary'>
                {action.label}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={onDismiss}
            hitSlop={8}
            accessibilityRole='button'
            accessibilityLabel={t('errors.a11yDismissUpdate')}
            accessibilityHint={t('common.a11yDismissBannerHint')}
          >
            <Icon name='close' family='Ionicons' size='sm' color={theme.colors.onSurfaceVariant} />
          </Pressable>
        </View>
      </View>
    );
  },
);

SoftUpdateBanner.displayName = 'SoftUpdateBanner';

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 1000,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 8,
  },
  text: {
    flex: 1,
  },
});
