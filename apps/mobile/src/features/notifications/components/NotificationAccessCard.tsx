/**
 * Asks for the phone's notification permission in context, from the user's
 * own tap (owner decision, spec open question 35; Android's guidance: ask
 * when the user can see why, from an action of theirs). Never at sign-in.
 *
 * By the permission (`notificationPermission.access`):
 * - `askable`: the caller's why (title, body) and "Allow notifications". The
 *   tap shows Android's dialog, once per tap, then reports the answer to the
 *   server and reads the permission again.
 * - `blocked`: the same why and "Open settings" (only the phone's settings
 *   can change it).
 * - `allowed`, `unsupported`, not read yet or unreadable: nothing.
 *
 * After a "Don't allow" in the dialog the card stays as it was and adds
 * nothing (no nagging): a first refusal leaves Android able to ask again, on
 * the next tap; a second one turns the button into "Open settings". Read
 * again on mount, on its screen's focus, on each return to the app and after
 * each dialog.
 *
 * DESIGN.md §19-E47: the `primaryContainer` notice of OsOffNotice with a `lg`
 * outline Button.
 */

import React, { memo, useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Button, Icon, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { Logger } from '@/utils/logger';

import { useNotificationPermissionOnMount } from '../hooks/useNotificationPermission';
import { askNotificationPermission } from '../services/notificationPermission';
import { reportOsPermissionIfChanged } from '../services/osPermissionReport';

const { base: sp, radius, sizing } = spacingTokens;

export interface NotificationAccessCardProps {
  /** What the user gets, translated by the caller ("Get told when your order is ready"). */
  title: string;
  /** When it arrives, translated by the caller. */
  body: string;
  testID: string;
  /** Outer spacing; nothing is drawn when the card has nothing to ask. */
  style?: StyleProp<ViewStyle>;
}

export const NotificationAccessCard = memo<NotificationAccessCardProps>(
  ({ title, body, testID, style }) => {
    const { t } = useTranslation();
    const theme = useTheme();
    const { permission, refresh } = useNotificationPermissionOnMount(true);

    const [asking, setAsking] = useState(false);
    const askingRef = useRef(false);

    const handleAllow = useCallback(() => {
      // One dialog per tap: a second tap while it is up does nothing.
      if (askingRef.current) return;
      askingRef.current = true;
      setAsking(true);
      void askNotificationPermission()
        .then(() => reportOsPermissionIfChanged())
        .finally(() => {
          askingRef.current = false;
          setAsking(false);
          refresh();
        });
    }, [refresh]);

    const handleOpenSettings = useCallback(() => {
      Linking.openSettings().catch((error: unknown) => {
        Logger.warn('Could not open the phone settings', {}, error as Error);
      });
    }, []);

    const access = permission?.access;
    if (access !== 'askable' && access !== 'blocked') return null;

    return (
      <View
        testID={testID}
        style={[styles.card, { backgroundColor: theme.colors.primaryContainer }, style]}
      >
        <View style={styles.row}>
          <Icon
            name='notifications-outline'
            family='Ionicons'
            size={sizing.icon.md}
            color={theme.colors.primary}
            style={styles.icon}
          />
          <View style={styles.text}>
            <Text variant='body.medium' weight='medium'>
              {title}
            </Text>
            <Text variant='body.small' color='secondary'>
              {body}
            </Text>
          </View>
        </View>
        {access === 'askable' ? (
          <Button
            testID={`${testID}-allow`}
            variant='outline'
            size='lg'
            fullWidth
            disabled={asking}
            onPress={handleAllow}
          >
            {t('notificationAccess.allow')}
          </Button>
        ) : (
          <Button
            testID={`${testID}-open-settings`}
            variant='outline'
            size='lg'
            fullWidth
            onPress={handleOpenSettings}
          >
            {t('notificationAccess.openSettings')}
          </Button>
        )}
      </View>
    );
  },
);

NotificationAccessCard.displayName = 'NotificationAccessCard';

const styles = StyleSheet.create({
  card: {
    gap: sp[3],
    padding: sp.md,
    borderRadius: radius.lg,
  },
  row: {
    flexDirection: 'row',
    gap: sp[3],
  },
  icon: {
    marginTop: sp.xxs,
  },
  text: {
    flex: 1,
    gap: sp.xxs,
  },
});
