/**
 * "Notifications are off for this app in your phone settings": shown when the
 * user said yes to the alerts but the phone blocks them. The app never changes
 * the consent from the phone's state; it only says so and offers the way out
 * (the sheet's blocked state and Settings carry their own "Open settings",
 * or, in Settings while Android can still ask, "Allow notifications").
 */

import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Icon, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp, radius } = spacingTokens;

const ICON_SIZE = 20;

interface OsOffNoticeProps {
  /** The hint line ("Turn them on to get the heads-up."); Settings leaves it out. */
  withHint?: boolean;
  testID?: string;
}

export const OsOffNotice = memo<OsOffNoticeProps>(({ withHint = true, testID }) => {
  const { t } = useTranslation();
  const theme = useTheme();

  return (
    <View
      testID={testID}
      accessibilityRole='alert'
      style={[styles.notice, { backgroundColor: theme.colors.primaryContainer }]}
    >
      <Icon
        name='notifications-off-outline'
        family='Ionicons'
        size={ICON_SIZE}
        color={theme.colors.primary}
        style={styles.icon}
      />
      <View style={styles.text}>
        <Text variant='body.medium' weight='medium'>
          {t('favoriteBack.osOff.body')}
        </Text>
        {withHint && (
          <Text variant='body.medium' color='secondary'>
            {t('favoriteBack.osOff.hint')}
          </Text>
        )}
      </View>
    </View>
  );
});

OsOffNotice.displayName = 'OsOffNotice';

const styles = StyleSheet.create({
  notice: {
    flexDirection: 'row',
    gap: sp[3],
    padding: sp.md,
    borderRadius: radius.lg,
  },
  icon: {
    marginTop: sp.xxs,
  },
  text: {
    flex: 1,
  },
});
