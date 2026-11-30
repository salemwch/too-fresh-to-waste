/**
 * The driver's notification switches, on the Earnings screen (owner,
 * 2026-11-22; drivers have no Settings screen): the master push switch and
 * "New jobs near me" (`channels.driver_jobs.push`). Both answer at once and go
 * back on a failed save; both are disabled while either save runs. With push
 * off the job switch shows off and cannot move, as the server would send no
 * job alert either way.
 *
 * Shares the one preferences read with Settings. Waiting: the Settings rows
 * skeleton; failed or paused offline: the message and Retry.
 */

import React, { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Switch, View, type StyleProp, type ViewStyle } from 'react-native';

import { Button, Text } from '@/design-system/components/atoms';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { SkeletonNotificationRows } from '@/features/profile/components/SkeletonNotificationRows';
import {
  useNotificationPreferences,
  useUpdateDriverJobsPush,
  useUpdatePushEnabled,
} from '@/features/profile/hooks/useNotificationPreferences';

const { base: sp, radius } = spacingTokens;

/** The dimmed title of a switch that cannot move (as on the saved-offers row in Settings). */
const DISABLED_TEXT_OPACITY = 0.4;

export interface DriverNotificationsCardProps {
  /** The screen's card surface (radius, shadow), so the card sits with its neighbours. */
  style?: StyleProp<ViewStyle>;
}

export const DriverNotificationsCard = memo<DriverNotificationsCardProps>(({ style }) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useStyles();
  const preferencesQuery = useNotificationPreferences();
  const preferences = preferencesQuery.data;
  const { refetch } = preferencesQuery;
  const { mutate: updatePush, isPending: savingPush } = useUpdatePushEnabled();
  const { mutate: updateJobs, isPending: savingJobs } = useUpdateDriverJobsPush();

  // One save at a time: each answer replaces the whole cached document.
  const saving = savingPush || savingJobs;
  const handlePush = useCallback((value: boolean) => updatePush(value), [updatePush]);
  const handleJobs = useCallback((value: boolean) => updateJobs(value), [updateJobs]);
  const handleRetry = useCallback(() => {
    void refetch();
  }, [refetch]);

  // Failed, or paused offline (it would hold the skeleton with no way out).
  const failed =
    (preferencesQuery.isError && !preferencesQuery.isFetching) || preferencesQuery.isPaused;
  const switchColors = useMemo(
    () => ({
      trackColor: { false: colors.outlineVariant, true: colors.primary },
      thumbColor: colors.surface,
      ios_backgroundColor: colors.outlineVariant,
    }),
    [colors.outlineVariant, colors.primary, colors.surface],
  );

  let body: React.ReactNode;
  if (preferences !== undefined) {
    const pushOn = preferences.globalPushEnabled;
    // A category never stored reads as its default: job alerts on.
    const jobsOn = preferences.channels.driver_jobs?.push ?? true;
    body = (
      <>
        <View style={styles.row}>
          <View style={styles.rowText}>
            <Text variant='body.medium' weight='medium'>
              {t('settings.pushNotifications')}
            </Text>
            <Text variant='body.small' color='secondary' style={styles.rowSubtitle}>
              {t('settings.pushDescription')}
            </Text>
          </View>
          <Switch
            testID='driver-push-switch'
            value={pushOn}
            onValueChange={handlePush}
            disabled={saving}
            accessibilityLabel={t('settings.pushNotifications')}
            accessibilityHint={t('settings.pushDescription')}
            {...switchColors}
          />
        </View>
        <View style={styles.row}>
          <View style={styles.rowText}>
            <Text
              variant='body.medium'
              weight='medium'
              style={!pushOn ? styles.disabledText : undefined}
            >
              {t('driver.jobAlertsTitle')}
            </Text>
            <Text variant='body.small' color='secondary' style={styles.rowSubtitle}>
              {t('driver.jobAlertsDescription')}
            </Text>
          </View>
          <Switch
            testID='driver-jobs-switch'
            value={pushOn && jobsOn}
            onValueChange={handleJobs}
            disabled={!pushOn || saving}
            accessibilityLabel={t('driver.jobAlertsTitle')}
            accessibilityHint={t('driver.jobAlertsDescription')}
            {...switchColors}
          />
        </View>
      </>
    );
  } else if (failed) {
    body = (
      <View testID='driver-notifications-error' style={styles.errorRow}>
        <Text
          variant='body.medium'
          color='secondary'
          style={styles.errorText}
          accessibilityRole='alert'
        >
          {t('settings.notificationsLoadFailed')}
        </Text>
        <Button
          testID='driver-notifications-retry'
          variant='outline'
          size='sm'
          onPress={handleRetry}
        >
          {t('common.retry')}
        </Button>
      </View>
    );
  } else {
    body = <SkeletonNotificationRows rows={2} />;
  }

  return (
    <View testID='driver-notifications-card' style={[styles.card, style]}>
      <Text variant='sectionTitle' style={styles.title}>
        {t('settings.notifications')}
      </Text>
      {body}
    </View>
  );
});

DriverNotificationsCard.displayName = 'DriverNotificationsCard';

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      paddingHorizontal: sp.md,
      paddingTop: sp.md,
    },
    title: { color: c.onSurface },
    // The rows of the Settings notifications card, so its skeleton takes their place exactly.
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: sp[3],
      borderBottomWidth: 1,
      borderBottomColor: c.outlineVariant,
    },
    rowText: {
      flex: 1,
      marginEnd: sp[3],
    },
    rowSubtitle: {
      marginTop: sp.xs,
    },
    disabledText: {
      opacity: DISABLED_TEXT_OPACITY,
    },
    errorRow: {
      alignItems: 'flex-start',
      gap: sp[3],
      paddingVertical: sp[3],
    },
    errorText: {
      alignSelf: 'stretch',
    },
  }),
);
