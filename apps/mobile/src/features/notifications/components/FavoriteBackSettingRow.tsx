/**
 * Settings: "Saved offers back in stock", consumers only.
 *
 * On = the consent is `granted` and the offers category is not `false` (a
 * missing key is not `false`). Toggling records the consent with source
 * `settings`; the server sets the offers category in the same write. The
 * switch moves at once and goes back with a toast if the write fails. It stays
 * disabled while the master switch is off, as before.
 *
 * The consent read has its own states: a spinner while it loads, "Retry"
 * when it failed with nothing known, so the switch never shows a wrong value.
 *
 * Turning it on while Android can still show its dialog asks Android, then
 * reports the answer to the server.
 *
 * With the consent granted and notifications off for the app: the notice,
 * with "Allow notifications" (asks Android) while Android can still ask, or
 * "Open settings" when only the phone's settings can change it. Re-checked on
 * focus, on resume and after each ask. A device without notification
 * permission shows no notice.
 *
 * Android, notifications allowed for the app (both the permission read and
 * the channel reading's own `appEnabled` say so: the two reads are separate
 * and either can be the stale one), the switch on, and the Offers channel
 * turned off on the phone: a notice saying so, with "Open phone settings"
 * (the channel's page; never a permission prompt). The switch shows the
 * server's preference whatever the channel says. Re-read on focus and on
 * resume; a failed read shows nothing (never claims "off"). Nothing on iOS.
 */

import React, { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Linking, StyleSheet, Switch, View } from 'react-native';

import { UserRole } from '@foodwaste/shared';

import { Button, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { useAppSelector } from '@/hooks/redux';
import { Logger } from '@/utils/logger';
import { showErrorToast } from '@/utils/toast';

import { useDecideFavoriteBack, useFavoriteBackConsent } from '../hooks/useFavoriteBackConsent';
import { useNotificationPermission } from '../hooks/useNotificationPermission';
import { useOffersChannelState } from '../hooks/useOffersChannelState';
import {
  askNotificationPermission,
  readNotificationPermission,
} from '../services/notificationPermission';
import { isOffersChannelOff, openOffersChannelSettings } from '../services/offersChannel';
import { reportOsPermissionIfChanged } from '../services/osPermissionReport';

import { OsOffNotice } from './OsOffNotice';

const { base: sp } = spacingTokens;

export interface FavoriteBackSettingRowProps {
  /** The master push switch. */
  pushEnabled: boolean;
  /** `channels.offers.push` as Settings last loaded it. */
  offersPush: boolean | undefined;
  /** Another Settings write is in flight. */
  busy: boolean;
  /** The server set the offers category with the consent: Settings mirrors it. */
  onOffersPushChange: (push: boolean) => void;
}

export const FavoriteBackSettingRow = memo<FavoriteBackSettingRowProps>(
  ({ pushEnabled, offersPush, busy, onOffersPushChange }) => {
    const { t } = useTranslation();
    const theme = useTheme();
    const isConsumer = useAppSelector(s => s.auth.user?.role) === UserRole.CONSUMER;

    const consent = useFavoriteBackConsent(isConsumer);
    const { mutateAsync: decide, isPending } = useDecideFavoriteBack();
    const granted = consent.data?.status === 'granted';
    const { permission, refresh: refreshPermission } = useNotificationPermission(
      isConsumer && granted,
    );

    /** The value the user just chose, shown until the server answers. */
    const [chosen, setChosen] = useState<boolean | null>(null);
    const isOn = chosen ?? (granted && offersPush !== false);
    const appAllowed = permission?.access === 'allowed';
    const offersChannel = useOffersChannelState(isConsumer && granted && appAllowed);

    /** Android's dialog, then the answer to the server and on screen. */
    const askAndReport = useCallback(async () => {
      await askNotificationPermission();
      void reportOsPermissionIfChanged();
      refreshPermission();
    }, [refreshPermission]);

    const handleChange = useCallback(
      (value: boolean) => {
        setChosen(value);
        decide({ decision: value ? 'granted' : 'revoked', source: 'settings' })
          .then(async () => {
            onOffersPushChange(value);
            if (!value) return;
            const now = await readNotificationPermission();
            if (now?.access === 'askable') await askAndReport();
          })
          .catch((error: unknown) => {
            Logger.error('Failed to update the saved-offer alerts', undefined, error as Error);
            showErrorToast(t('favoriteBack.answerFailed'));
          })
          .finally(() => setChosen(null));
      },
      [decide, onOffersPushChange, askAndReport, t],
    );

    const handleAllow = useCallback(() => {
      void askAndReport();
    }, [askAndReport]);

    const handleOpenSettings = useCallback(() => {
      Linking.openSettings().catch((error: unknown) => {
        Logger.warn('Could not open the phone settings', {}, error as Error);
      });
    }, []);

    const handleOpenChannelSettings = useCallback(() => {
      void openOffersChannelSettings();
    }, []);

    const { refetch } = consent;
    const handleRetry = useCallback(() => {
      void refetch();
    }, [refetch]);

    if (!isConsumer) return null;

    // The permission is read only while the consent is granted (null otherwise).
    const osOff =
      permission?.access === 'askable' || permission?.access === 'blocked'
        ? permission.access
        : null;
    // Read only while the permission says allowed (app-wide off is the notice
    // above); the reading's own appEnabled guards a permission read that lags.
    const channelOff = appAllowed && isOn && pushEnabled && isOffersChannelOff(offersChannel);

    let control: React.ReactNode;
    if (consent.data !== undefined) {
      control = (
        <Switch
          testID='favorite-back-switch'
          value={isOn && pushEnabled}
          onValueChange={handleChange}
          disabled={!pushEnabled || busy || isPending}
          accessibilityLabel={t('settings.favoriteBackTitle')}
          accessibilityHint={t('settings.favoriteBackDescription')}
          trackColor={{ false: theme.colors.outlineVariant, true: theme.colors.primary }}
          thumbColor={theme.colors.surface}
          ios_backgroundColor={theme.colors.outlineVariant}
        />
      );
    } else if (consent.isError) {
      control = (
        <Button testID='favorite-back-retry' variant='text' size='sm' onPress={handleRetry}>
          {t('common.retry')}
        </Button>
      );
    } else {
      control = (
        <ActivityIndicator
          testID='favorite-back-loading'
          size='small'
          color={theme.colors.primary}
          accessibilityLabel={t('common.loading')}
          accessibilityHint={t('common.a11yLoadingHint')}
        />
      );
    }

    return (
      <View style={[styles.row, { borderBottomColor: theme.colors.outlineVariant }]}>
        <View style={styles.line}>
          <View style={styles.text}>
            <Text
              variant='body.medium'
              weight='medium'
              style={!pushEnabled ? styles.disabledText : undefined}
            >
              {t('settings.favoriteBackTitle')}
            </Text>
            <Text variant='body.small' color='secondary' style={styles.subtitle}>
              {t('settings.favoriteBackDescription')}
            </Text>
          </View>
          {control}
        </View>

        {osOff !== null && (
          <View style={styles.osOff}>
            <OsOffNotice testID='favorite-back-settings-os-off' withHint={false} />
            {osOff === 'askable' ? (
              <Button
                testID='favorite-back-settings-allow'
                variant='outline'
                size='lg'
                fullWidth
                onPress={handleAllow}
              >
                {t('favoriteBack.osOff.allow')}
              </Button>
            ) : (
              <Button
                testID='favorite-back-settings-open'
                variant='outline'
                size='lg'
                fullWidth
                onPress={handleOpenSettings}
              >
                {t('favoriteBack.osOff.openSettings')}
              </Button>
            )}
          </View>
        )}

        {channelOff && (
          <View style={styles.osOff}>
            <OsOffNotice testID='favorite-back-channel-off' scope='offersChannel' />
            <Button
              testID='favorite-back-channel-open'
              variant='outline'
              size='lg'
              fullWidth
              onPress={handleOpenChannelSettings}
            >
              {t('favoriteBack.channelOff.openSettings')}
            </Button>
          </View>
        )}
      </View>
    );
  },
);

FavoriteBackSettingRow.displayName = 'FavoriteBackSettingRow';

const styles = StyleSheet.create({
  row: {
    paddingVertical: sp[3],
    borderBottomWidth: 1,
  },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  text: {
    flex: 1,
    marginEnd: sp[3],
  },
  subtitle: {
    marginTop: sp.xxs,
  },
  disabledText: {
    opacity: 0.4,
  },
  osOff: {
    marginTop: sp[3],
    gap: sp.sm,
  },
});
