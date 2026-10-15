/**
 * Heroes Wall consent: the switches that put someone on the public wall at
 * toofreshtowaste.com/heroes, and take them off it.
 *
 * Rendered in the Profile tab's Privacy card (where people find it) and on the
 * Privacy screen. One component, so the two cannot drift. Rows follow the
 * Profile card's MenuItem: Ionicons glyph, body label, trailing control, a
 * hairline under each row, and the explanation as a hint line beneath.
 *
 * State machine (.claude/work/heroes-wall.md):
 *   off -> on, no photo          main switch, only after a confirmation
 *   on, no photo <-> on, photo   photo switch, immediate
 *   on, * -> off                 main switch, immediate, clears the photo
 *   off + photo                  forbidden: never sent, never shown
 */

import React, { memo, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Linking, Pressable, StyleSheet, Switch, View } from 'react-native';

import { Icon, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { useHeroWallConsent } from '@/features/leaderboard/hooks/useHeroWallConsent';
import { useLoyaltyAccount } from '@/features/loyalty/hooks/useLoyalty';
import { canShowHeroWallPhoto } from '@/features/profile/utils/heroWallPhoto';
import { useUserProfile } from '@/hooks/useUserProfile';
import { showAlert } from '@/utils/alert';

import type { HeroWallChoice } from '@/features/loyalty/types/loyalty.types';

const { base: sp, touchTarget } = spacingTokens;

/** The website has the same pages in every app language. */
const SITE_LOCALES: ReadonlyArray<string> = ['en', 'fr', 'ar'];

interface ConsentSwitchRowProps {
  icon: string;
  label: string;
  /** What the switch makes public: the screen reader hint and the line beneath. */
  helper: string;
  value: boolean;
  /** Not operable: account not loaded yet, or a change in flight. */
  disabled: boolean;
  /** Greyed out, like a disabled MenuItem: only while the real state is unknown. */
  dimmed: boolean;
  onToggle: () => void;
}

/**
 * The whole row is the control (role `switch`, 44pt+ tall), and the `Switch`
 * inside is only its picture: it takes no touches and is hidden from screen
 * readers, so a tap anywhere on the row toggles once and TalkBack/VoiceOver
 * meet one element, not two. The hint line repeats the row's
 * `accessibilityHint` for sighted readers, so it is hidden from screen readers
 * too rather than read twice.
 */
const ConsentSwitchRowComponent: React.FC<ConsentSwitchRowProps> = ({
  icon,
  label,
  helper,
  value,
  disabled,
  dimmed,
  onToggle,
}) => {
  const theme = useTheme();
  const trackColor = useMemo(
    () => ({ false: theme.colors.surfaceVariant, true: theme.colors.primaryContainer }),
    [theme.colors.surfaceVariant, theme.colors.primaryContainer],
  );
  const glyphColor = dimmed ? theme.colors.outlineVariant : theme.colors.onSurfaceVariant;

  return (
    <View>
      <Pressable
        style={[
          styles.row,
          { borderBottomColor: theme.colors.outlineVariant },
          dimmed && styles.rowDimmed,
        ]}
        onPress={onToggle}
        disabled={disabled}
        accessibilityRole='switch'
        accessibilityLabel={label}
        accessibilityHint={helper}
        accessibilityState={{ checked: value, disabled }}
      >
        <View style={styles.rowLeft}>
          <Icon name={icon} family='Ionicons' size='lg' color={glyphColor} />
          <Text
            variant='body'
            size='md'
            style={[styles.rowLabel, dimmed && { color: theme.colors.outlineVariant }]}
          >
            {label}
          </Text>
        </View>
        <View
          pointerEvents='none'
          accessibilityElementsHidden
          importantForAccessibility='no-hide-descendants'
        >
          <Switch
            value={value}
            disabled={disabled}
            trackColor={trackColor}
            thumbColor={value ? theme.colors.primary : theme.colors.outlineVariant}
          />
        </View>
      </Pressable>
      <Text
        variant='body'
        size='xs'
        color='secondary'
        style={styles.hint}
        accessibilityElementsHidden
        importantForAccessibility='no-hide-descendants'
      >
        {helper}
      </Text>
    </View>
  );
};

const ConsentSwitchRow = memo(ConsentSwitchRowComponent);

export const HeroWallSettings: React.FC = () => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const siteLocale = SITE_LOCALES.includes(i18n.language) ? i18n.language : 'en';

  /*
   * The account query on its own: a slow or failed gamification request (which
   * `useLoyalty` also waits on) must neither keep these switches disabled nor
   * hide a failed account load.
   */
  const { data: account, error: accountError, refetch: refetchAccount } = useLoyaltyAccount();
  const { user } = useUserProfile();
  const { mutate: mutateHeroWall, isPending: isSaving } = useHeroWallConsent();

  /** Set while the join confirmation is open, so a double tap cannot open two. */
  const confirmOpenRef = useRef(false);

  /*
   * Off unless the account says otherwise: an account served by a backend that
   * predates the field has no `heroWall` at all. The photo switch only means
   * something while the main one is on. Until the account has loaded the real
   * state is unknown, so the switches are disabled (and greyed) rather than
   * offering a toggle of a state nobody has read. While a change is in flight
   * they are disabled too, so a second change cannot race the first one's
   * rollback; they are not greyed then, which would flash on every tap.
   */
  const heroWallOn = account?.heroWall?.optedIn === true;
  const photoOn = heroWallOn && account?.heroWall?.showPhoto === true;
  const accountUnavailable = account === undefined;
  const disabled = accountUnavailable || isSaving;
  const loadFailed = accountUnavailable && accountError != null;
  const photoShowable = canShowHeroWallPhoto(user?.profileImage, user?.avatar);

  const save = useCallback(
    (choice: HeroWallChoice) => {
      mutateHeroWall(choice, {
        onError: () => {
          showAlert(t('profile.heroWallTitle'), t('profile.heroWallSaveError'), undefined, {
            type: 'error',
          });
        },
      });
    },
    [mutateHeroWall, t],
  );

  const handleMainToggle = useCallback(() => {
    if (heroWallOn) {
      // Leaving is immediate, and takes the photo with it.
      save({ optedIn: false, showPhoto: false });
      return;
    }
    if (confirmOpenRef.current) return;
    confirmOpenRef.current = true;
    const release = () => {
      confirmOpenRef.current = false;
    };
    /*
     * React Native's Alert, not `showAlert`: in production `showAlert` turns
     * into a toast and runs the first non-cancel button by itself after four
     * seconds. That would publish someone's name without their answer.
     */
    Alert.alert(
      t('profile.heroWallConfirmTitle'),
      t('profile.heroWallConfirmBody'),
      [
        { text: t('profile.heroWallConfirmCancel'), style: 'cancel', onPress: release },
        {
          text: t('profile.heroWallConfirmJoin'),
          onPress: () => {
            release();
            save({ optedIn: true, showPhoto: false });
          },
        },
      ],
      // Android back or a tap outside dismisses without a button: that is a no.
      { cancelable: true, onDismiss: release },
    );
  }, [heroWallOn, save, t]);

  const handlePhotoToggle = useCallback(() => {
    save({ optedIn: true, showPhoto: !photoOn });
  }, [photoOn, save]);

  const handleOpenWall = useCallback(() => {
    void Linking.openURL(`https://toofreshtowaste.com/${siteLocale}/heroes`);
  }, [siteLocale]);

  const handleRetry = useCallback(() => {
    void refetchAccount();
  }, [refetchAccount]);

  return (
    <View>
      <ConsentSwitchRow
        icon='people-outline'
        label={t('profile.heroWallShowMe')}
        helper={t('profile.heroWallShowMeHelper')}
        value={heroWallOn}
        disabled={disabled}
        dimmed={accountUnavailable}
        onToggle={handleMainToggle}
      />
      {heroWallOn && (
        <ConsentSwitchRow
          icon='camera-outline'
          label={t('profile.heroWallShowPhoto')}
          helper={
            photoShowable
              ? t('profile.heroWallShowPhotoHelper')
              : t('profile.heroWallNoPhotoHelper')
          }
          value={photoOn}
          disabled={disabled}
          dimmed={accountUnavailable}
          onToggle={handlePhotoToggle}
        />
      )}
      {loadFailed && (
        <View style={styles.loadError}>
          <Text variant='body' size='xs' color='secondary' style={styles.loadErrorText}>
            {t('profile.heroWallLoadError')}
          </Text>
          <Pressable
            style={styles.retryButton}
            onPress={handleRetry}
            accessibilityRole='button'
            accessibilityLabel={t('common.retry')}
            accessibilityHint={t('profile.heroWallA11yRetryHint')}
          >
            <Text variant='body' size='sm' weight='semibold' color={theme.colors.primary}>
              {t('common.retry')}
            </Text>
          </Pressable>
        </View>
      )}
      <Pressable
        style={[styles.row, { borderBottomColor: theme.colors.outlineVariant }]}
        onPress={handleOpenWall}
        accessibilityRole='link'
        accessibilityLabel={t('profile.heroWallSeeWall')}
        accessibilityHint={t('common.a11yOpenLinkHint')}
      >
        <View style={styles.rowLeft}>
          <Icon
            name='globe-outline'
            family='Ionicons'
            size='lg'
            color={theme.colors.onSurfaceVariant}
          />
          <Text variant='body' size='md' style={styles.rowLabel}>
            {t('profile.heroWallSeeWall')}
          </Text>
        </View>
        <Icon
          name='chevron-forward'
          family='Ionicons'
          size='md'
          color={theme.colors.onSurfaceVariant}
        />
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  // Same geometry as ProfileScreen's `menuItem` / `menuItemLeft` / `menuItemLabel`.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: sp[3],
    minHeight: touchTarget.minimum,
    paddingVertical: sp[3],
    borderBottomWidth: 1,
  },
  rowDimmed: { opacity: 0.5 },
  rowLeft: { flexDirection: 'row', alignItems: 'center', flex: 1 },
  rowLabel: { marginStart: sp[3], flexShrink: 1 },
  // Same as ProfileScreen's `biometricHint`.
  hint: { marginTop: sp.sm, paddingHorizontal: sp.xs },
  loadError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp[3],
    marginTop: sp.sm,
    paddingHorizontal: sp.xs,
  },
  loadErrorText: { flex: 1 },
  retryButton: {
    minHeight: touchTarget.minimum,
    minWidth: touchTarget.minimum,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
