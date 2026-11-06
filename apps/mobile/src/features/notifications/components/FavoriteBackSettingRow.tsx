/**
 * Settings: "Saved offers back in stock", consumers only.
 *
 * On = the consent is `granted` and the offers category is not `false` (a
 * missing key is not `false`). Toggling records the consent with source
 * `settings`; the server sets the offers category in the same write. The
 * switch moves at once and goes back with a toast if the write fails. It stays
 * disabled while the master switch is off, and while its own write is in
 * flight: one tap at a time, so a rollback never lands over a later answer
 * (the Heroes Wall pattern). Nothing reaches the screen or the parent once the
 * row has gone.
 *
 * The consent read has its own states: a switch skeleton past 300 ms (counted
 * from `loadingSince` when Settings passes it, so taking over from its rows
 * skeleton never hides the slot again), "Retry" when it failed, or is paused
 * offline, with nothing known, so the switch never shows a wrong value.
 *
 * Turning it on while Android can still show its dialog asks Android at once,
 * beside the save (the dialog never waits on the network), then reports the
 * answer to the server. A failed save goes back and toasts once the dialog
 * has closed, never under it.
 *
 * With the consent granted (saved: not while the write is in flight) and
 * notifications off for the app: the notice,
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

import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, StyleSheet, Switch, View } from 'react-native';

import { UserRole } from '@foodwaste/shared';

import { Button, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { SkeletonSwitch } from '@/features/profile/components/SkeletonNotificationRows';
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
  /**
   * When Settings started waiting (`Date.now()`): the switch skeleton reveals
   * 300 ms after it, not 300 ms after this row mounts.
   */
  loadingSince?: number;
}

export const FavoriteBackSettingRow = memo<FavoriteBackSettingRowProps>(
  ({ pushEnabled, offersPush, busy, onOffersPushChange, loadingSince }) => {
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

    /** A write that lands after the row has gone tells nobody. */
    const mountedRef = useRef(true);
    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    /** Android's dialog, then the answer to the server and on screen. */
    const askAndReport = useCallback(async () => {
      await askNotificationPermission();
      void reportOsPermissionIfChanged();
      refreshPermission();
    }, [refreshPermission]);

    /** Asks only while Android still can; settles once the dialog has closed. Never rejects. */
    const askIfAskable = useCallback(async () => {
      const now = await readNotificationPermission();
      if (now?.access === 'askable') await askAndReport();
    }, [askAndReport]);

    const handleChange = useCallback(
      (value: boolean) => {
        setChosen(value);
        // The dialog does not wait on the network: asked now, beside the save.
        const asked = value ? askIfAskable() : Promise.resolve();
        decide({ decision: value ? 'granted' : 'revoked', source: 'settings' })
          .then(() => {
            if (mountedRef.current) onOffersPushChange(value);
          })
          .catch(async (error: unknown) => {
            Logger.error('Failed to update the saved-offer alerts', undefined, error as Error);
            // Never under the dialog: the toast waits until it has closed.
            await asked;
            if (mountedRef.current) showErrorToast(t('favoriteBack.answerFailed'));
          })
          .finally(() => {
            if (mountedRef.current) setChosen(null);
          });
      },
      [decide, onOffersPushChange, askIfAskable, t],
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

    // The permission is read only while the consent is granted (null otherwise);
    // while the write is in flight that consent is not saved yet: no notice.
    const osOff =
      !isPending && (permission?.access === 'askable' || permission?.access === 'blocked')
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
    } else if (consent.isError || consent.isPaused) {
      control = (
        <Button testID='favorite-back-retry' variant='text' size='sm' onPress={handleRetry}>
          {t('common.retry')}
        </Button>
      );
    } else {
      control = (
        <SkeletonSwitch
          testID='favorite-back-loading'
          {...(loadingSince !== undefined && { since: loadingSince })}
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
