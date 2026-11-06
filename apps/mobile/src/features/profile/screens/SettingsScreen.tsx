/**
 * Settings Screen
 * App settings and preferences
 */

import React, { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Linking, View, StyleSheet, ScrollView, Switch, Pressable } from 'react-native';
import RNRestart from 'react-native-restart';

import { persistNativeDirection, setAppDirection } from '@/i18n/direction';
import { UserRole } from '@foodwaste/shared';

import { Button, Text, Card } from '@/design-system/components/atoms';
import { SUPPORTED_LANGUAGES, setStoredLanguage, getCurrentLanguage } from '@/i18n';
import type { AppLanguage } from '@/i18n';
import { DARK_MODE_ENABLED, useTheme } from '@/design-system/providers';
import { FavoriteBackSettingRow } from '@/features/notifications/components/FavoriteBackSettingRow';
import { useAppSelector } from '@/hooks/redux';
import { Logger } from '@/utils/logger';

import { SkeletonNotificationRows } from '../components/SkeletonNotificationRows';
import {
  useMirrorOffersPush,
  useNotificationPreferences,
  useUpdatePushEnabled,
} from '../hooks/useNotificationPreferences';

import type { ThemeMode } from '@/design-system/types';
import type { MainStackParamList } from '@/navigation/types';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

/** The Notifications card: its rows, the failed (or offline) message, or the wait. */
type CardState = 'ready' | 'failed' | 'waiting';

type SettingsScreenNavigationProp = NativeStackNavigationProp<MainStackParamList, 'Settings'>;

interface SettingsScreenProps {
  navigation: SettingsScreenNavigationProp;
}

// Geoapify's free tier permits commercial use only while this attribution stays
// visible, and requires this exact wording — do not translate the brand string.
const GEOAPIFY_URL = 'https://www.geoapify.com/';
// i18n-exempt: Geoapify's required attribution wording.
const GEOAPIFY_ATTRIBUTION = 'Powered by Geoapify';

/**
 * Appearance options, in the order they are shown.
 *
 * `auto` is offered but is **not** the app default - `App.tsx` still mounts
 * `defaultTheme='light'` deliberately. Until every screen has been verified in
 * dark (MOBILE_DESIGN_DECISION_BRIEF.md MD3, phase 6), defaulting to `auto`
 * would flip a large share of users onto a theme nobody has checked. Choosing it
 * here is opt-in, which is exactly what makes dark reachable for testing.
 *
 * Unlike a language change this needs no restart: `ThemeProvider` recomputes
 * `colorScheme` from React state, so the tree re-renders in place.
 */
const THEME_OPTIONS: ReadonlyArray<{ mode: ThemeMode; labelKey: string }> = [
  { mode: 'light', labelKey: 'settings.themeLight' },
  { mode: 'dark', labelKey: 'settings.themeDark' },
  { mode: 'auto', labelKey: 'settings.themeAuto' },
];

export const SettingsScreen: React.FC<SettingsScreenProps> = ({ navigation: _navigation }) => {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const [currentLang, setCurrentLang] = useState<AppLanguage>(getCurrentLanguage());

  /**
   * No restart, no confirmation: the provider recomputes from state, so the
   * change is immediate and reversible in one tap. That is the whole reason
   * this is safe to ship while `auto` is still not the default.
   */
  const handleThemeChange = useCallback(
    (mode: ThemeMode) => {
      if (mode === theme.mode) return;
      theme.setTheme(mode);
      Logger.info('Theme changed', { mode });
    },
    [theme],
  );

  const handleLanguageChange = useCallback(
    (lang: AppLanguage) => {
      if (lang === currentLang) return;

      const wasRTL = currentLang === 'ar';
      const willBeRTL = lang === 'ar';
      const directionChanges = wasRTL !== willBeRTL;

      setStoredLanguage(lang);
      void i18n.changeLanguage(lang);
      setCurrentLang(lang);

      if (directionChanges) {
        // Save the RTL preference so it applies on the next launch
        persistNativeDirection(willBeRTL ? 'rtl' : 'ltr');

        // Android requires Activity recreation for layout direction to take effect.
        // Prompt the user to restart now — on relaunch the correct RTL/LTR layout loads.
        setTimeout(() => {
          Alert.alert(t('settings.restartRequired'), t('settings.restartMessage'), [
            { text: t('settings.restartLater'), style: 'cancel' },
            {
              text: t('settings.restartNow'),
              style: 'destructive',
              onPress: () => {
                /*
                 * PUBLISH THE DIRECTION BEFORE RESTARTING, OR JS AND THE LAYOUT
                 * DISAGREE FOR THE WHOLE SESSION.
                 *
                 * `RNRestart.restart()` tries `recreateReactContextInBackground()`
                 * and falls back to `Activity.recreate()` - which is the path
                 * taken here, since the instance-manager API it wants belongs to
                 * the old architecture. `recreate()` rebuilds the native side, so
                 * the layout picks the new direction up, but the JS context is
                 * NOT re-created: `@/i18n` does not run again, so the direction
                 * it published at startup would stand for the rest of the
                 * session.
                 *
                 * Measured before this line existed: after switching to Arabic
                 * this way, the layout was mirrored while every chevron, every
                 * gradient and every `textAlignStart` still answered LTR.
                 *
                 * Set here rather than next to `forceRTL` above on purpose. The
                 * "Later" button leaves the native layout alone, and JS must
                 * stay with it - a direction published now would mirror the
                 * icons over an unmirrored layout until the user restarted.
                 */
                setAppDirection(willBeRTL ? 'rtl' : 'ltr');
                RNRestart.restart();
              },
            },
          ]);
        }, 300);
      }
    },
    [currentLang, i18n, t],
  );

  // ── Notification preferences: one cached read, shared with the Profile prefetch ─
  const preferencesQuery = useNotificationPreferences();
  const preferences = preferencesQuery.data;
  const { refetch: refetchPreferences } = preferencesQuery;
  const { mutate: updatePushEnabled, isPending: isUpdatingPush } = useUpdatePushEnabled();
  const handleOffersPushChange = useMirrorOffersPush();
  // The saved-offers row renders for consumers only; the skeleton matches it.
  const isConsumer = useAppSelector(s => s.auth.user?.role) === UserRole.CONSUMER;

  const handleTogglePush = useCallback(
    (value: boolean) => updatePushEnabled(value),
    [updatePushEnabled],
  );

  const handleRetryPreferences = useCallback(() => {
    void refetchPreferences();
  }, [refetchPreferences]);

  // ── Derived values ──────────────────────────────────────────────────────────
  const pushEnabled = preferences?.globalPushEnabled ?? false;
  // Failed, or paused offline (the default networkMode waits for a connection,
  // which would hold the skeleton with no way out): the message and Retry.
  const preferencesFailed =
    (preferencesQuery.isError && !preferencesQuery.isFetching) || preferencesQuery.isPaused;
  const cardState: CardState =
    preferences !== undefined ? 'ready' : preferencesFailed ? 'failed' : 'waiting';

  /*
   * When the card began its current wait (the rows skeleton mounts then).
   * The saved-offers switch skeleton counts its 300 ms from it, so taking
   * over from the rows mid-wait never hides the slot again. A new wait (after
   * the failed state) starts a new count; the rows landing keep it.
   */
  const [wait, setWait] = useState(() => ({ state: cardState, since: Date.now() }));
  if (wait.state !== cardState) {
    setWait({ state: cardState, since: cardState === 'waiting' ? Date.now() : wait.since });
  }
  const loadingSince = wait.since;

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* Notifications Section */}
        <Card style={styles.card}>
          <Text variant='headline.medium' weight='semibold' style={styles.sectionTitle}>
            {t('settings.notifications')}
          </Text>

          {preferences !== undefined ? (
            <>
              {/* Master push toggle */}
              <View style={[styles.row, { borderBottomColor: theme.colors.outlineVariant }]}>
                <View style={styles.rowText}>
                  <Text variant='body.medium' weight='medium'>
                    {t('settings.pushNotifications')}
                  </Text>
                  <Text variant='body.small' color='secondary' style={styles.rowSubtitle}>
                    {t('settings.pushDescription')}
                  </Text>
                </View>
                <Switch
                  testID='settings-push-switch'
                  value={pushEnabled}
                  onValueChange={handleTogglePush}
                  disabled={isUpdatingPush}
                  trackColor={{ false: theme.colors.outlineVariant, true: theme.colors.primary }}
                  thumbColor={theme.colors.surface}
                  ios_backgroundColor={theme.colors.outlineVariant}
                />
              </View>

              {/* Saved offers back in stock (consumers only): the consent switch. */}
              <FavoriteBackSettingRow
                pushEnabled={pushEnabled}
                offersPush={preferences.channels?.offers?.push}
                busy={isUpdatingPush}
                onOffersPushChange={handleOffersPushChange}
                loadingSince={loadingSince}
              />
            </>
          ) : preferencesFailed ? (
            <View testID='settings-notifications-error' style={styles.errorRow}>
              <Text
                variant='body.medium'
                color='secondary'
                style={styles.errorText}
                accessibilityRole='alert'
              >
                {t('settings.notificationsLoadFailed')}
              </Text>
              <Button
                testID='settings-notifications-retry'
                variant='outline'
                size='sm'
                onPress={handleRetryPreferences}
              >
                {t('common.retry')}
              </Button>
            </View>
          ) : (
            <SkeletonNotificationRows rows={isConsumer ? 2 : 1} />
          )}
        </Card>

        {/* Language Section */}
        <Card style={[styles.card, styles.languageCard]}>
          <Text variant='headline.medium' weight='semibold' style={styles.sectionTitle}>
            {t('settings.language')}
          </Text>

          <View style={[styles.pillContainer, { backgroundColor: theme.colors.surfaceVariant }]}>
            {(
              Object.entries(SUPPORTED_LANGUAGES) as [
                AppLanguage,
                (typeof SUPPORTED_LANGUAGES)[AppLanguage],
              ][]
            ).map(([code, lang]) => {
              const isSelected = currentLang === code;
              return (
                <Pressable
                  key={code}
                  style={[
                    styles.languagePill,
                    isSelected && { backgroundColor: theme.colors.primary },
                  ]}
                  onPress={() => handleLanguageChange(code)}
                  accessibilityRole='radio'
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={`${t(lang.labelKey)} (${lang.nativeLabel})`}
                  accessibilityHint={t('settings.a11ySwitchLanguageHint')}
                >
                  <Text
                    variant='body.medium'
                    weight={isSelected ? 'semibold' : 'medium'}
                    style={selectedLanguageLabelStyle(isSelected, theme)}
                  >
                    {lang.nativeLabel}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Card>

        {/* Appearance Section - hidden while the dark rollout gate is closed.
            The control is the only caller of setTheme, so with it hidden the
            saved theme never changes; App.tsx also locks the provider so an
            already-saved dark preference cannot leave anyone stuck. */}
        {DARK_MODE_ENABLED && (
          <Card style={[styles.card, styles.appearanceCard]}>
            <Text variant='headline.medium' weight='semibold' style={styles.sectionTitle}>
              {t('settings.appearance')}
            </Text>

            <Text variant='body.small' color='secondary' style={styles.rowSubtitle}>
              {t('settings.appearanceDescription')}
            </Text>

            <View
              style={[styles.pillContainer, { backgroundColor: theme.colors.surfaceVariant }]}
              accessibilityRole='radiogroup'
              accessibilityLabel={t('settings.appearance')}
              accessibilityHint={t('settings.appearanceDescription')}
            >
              {THEME_OPTIONS.map(({ mode, labelKey }) => {
                const isSelected = theme.mode === mode;
                return (
                  <Pressable
                    key={mode}
                    testID={`theme-option-${mode}`}
                    style={[
                      styles.languagePill,
                      isSelected && { backgroundColor: theme.colors.primary },
                    ]}
                    onPress={() => handleThemeChange(mode)}
                    accessibilityRole='radio'
                    accessibilityState={{ selected: isSelected }}
                    accessibilityLabel={t(labelKey)}
                    accessibilityHint={t('settings.a11ySwitchThemeHint')}
                  >
                    <Text
                      variant='body.medium'
                      weight={isSelected ? 'semibold' : 'medium'}
                      style={selectedLanguageLabelStyle(isSelected, theme)}
                    >
                      {t(labelKey)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </Card>
        )}

        {/* Attributions Section */}
        <Card style={[styles.card, styles.attributionCard]}>
          <Text variant='headline.medium' weight='semibold' style={styles.sectionTitle}>
            {t('settings.attributions')}
          </Text>

          <Text variant='body.small' color='secondary' style={styles.rowSubtitle}>
            {t('settings.geocodingAttribution')}
          </Text>

          <Pressable
            onPress={() => {
              void Linking.openURL(GEOAPIFY_URL);
            }}
            style={styles.attributionLink}
            accessibilityRole='link'
            accessibilityLabel={GEOAPIFY_ATTRIBUTION}
            accessibilityHint={t('settings.a11yOpenGeoapifyHint')}
          >
            <Text
              variant='body.medium'
              weight='medium'
              style={[styles.attributionText, { color: theme.colors.primary }]}
            >
              {GEOAPIFY_ATTRIBUTION}
            </Text>
          </Pressable>
        </Card>
      </ScrollView>
    </View>
  );
};

/**
 * Selected language chip sits on the primary fill, so its label needs the
 * on-primary colour. Returning the object from a helper keeps the literal out of
 * JSX and off the raw-hex list in .claude/rules/ui-ux.md.
 */
const selectedLanguageLabelStyle = (isSelected: boolean, theme: ReturnType<typeof useTheme>) => ({
  color: isSelected ? theme.colors.onPrimary : theme.colors.onSurfaceVariant,
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
  },
  card: {
    padding: sp[5],
  },
  sectionTitle: {
    marginBottom: 8,
  },
  errorRow: {
    alignItems: 'flex-start',
    gap: sp[3],
    paddingVertical: sp[3],
  },
  errorText: {
    alignSelf: 'stretch',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  rowText: {
    flex: 1,
    marginEnd: sp[3],
  },
  rowSubtitle: {
    marginTop: 2,
  },
  languageCard: {
    marginTop: 16,
  },
  pillContainer: {
    flexDirection: 'row',
    borderRadius: 12,
    padding: 4,
    marginTop: 4,
  },
  languagePill: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 10,
  },
  appearanceCard: {
    marginTop: 16,
  },
  attributionCard: {
    marginTop: 16,
  },
  attributionLink: {
    alignSelf: 'flex-start',
    paddingVertical: 8,
  },
  attributionText: {
    textDecorationLine: 'underline',
  },
});
