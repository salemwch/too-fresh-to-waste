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

/** What the phone blocks: every notification of the app, or only the Offers channel (Android). */
type BlockedScope = 'app' | 'offersChannel';

/** Property names end in `Key` so usedKeys.test.ts finds these keys. */
const COPY = {
  app: { bodyKey: 'favoriteBack.osOff.body', hintKey: 'favoriteBack.osOff.hint' },
  offersChannel: {
    bodyKey: 'favoriteBack.channelOff.body',
    hintKey: 'favoriteBack.channelOff.hint',
  },
} as const satisfies Record<BlockedScope, { bodyKey: string; hintKey: string }>;

interface OsOffNoticeProps {
  /** The hint line ("Turn them on to get the heads-up."); Settings leaves it out of the app notice. */
  withHint?: boolean;
  /** Default `app`. */
  scope?: BlockedScope;
  testID?: string;
}

export const OsOffNotice = memo<OsOffNoticeProps>(({ withHint = true, scope = 'app', testID }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const copy = COPY[scope];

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
          {t(copy.bodyKey)}
        </Text>
        {withHint && (
          <Text variant='body.medium' color='secondary'>
            {t(copy.hintKey)}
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
