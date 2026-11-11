/**
 * Privacy Screen
 * Privacy settings and data management
 *
 * Deleting the account confirms inline (ReauthConfirmStep), not in an Alert:
 * an Alert cannot take a password on Android. The server re-authenticates
 * first (OWASP ASVS 4.0.3 3.3.4): an account known to be local types its
 * password in the step; any other confirms with the button, and the server
 * either needs a recent sign-in (RECENT_SIGN_IN_REQUIRED, "Sign in again") or
 * answers CURRENT_PASSWORD_INCORRECT when the account has a linked password,
 * which opens the field. The password lives only in this screen's state:
 * cleared after every attempt, never logged or stored.
 */

import { ACCOUNT_DELETION_ERROR_CODES, type AccountDeletionErrorCode } from '@foodwaste/shared';
import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  Linking,
  Share,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';

import { Text, Button, Card } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { colorTokens } from '@/design-system/tokens/colors';

const BORDER = colorTokens.base.neutral[200];
import { deleteAccountAsync, logoutAsync } from '@/features/auth/store/authSlice';
import { resolveAuthError } from '@/features/auth/utils/resolveAuthError';
import { PrivacyConsentModal } from '@/features/leaderboard/components/PrivacyConsentModal';
import { useLoyalty } from '@/features/loyalty/hooks/useLoyalty';
import { HeroWallSettings } from '@/features/profile/components/HeroWallSettings';
import { ReauthConfirmStep, ReauthNotice } from '@/features/profile/components/ReauthConfirmStep';
import { privacyService } from '@/features/profile/services/privacyService';
import { useAppDispatch, useAppSelector } from '@/hooks';
import { showAlert } from '@/utils/alert';

import type { MainStackParamList } from '@/navigation/types';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

type PrivacyScreenNavigationProp = NativeStackNavigationProp<MainStackParamList, 'Privacy'>;

const PRIMARY = colorTokens.base.primary[500];
const DANGER_BORDER = '#ffebee';

/** Safely under Android's ~1 MB Binder limit for the share intent, UTF-16 included. */
const MAX_SHARE_CHARS = 200_000;

interface PrivacyScreenProps {
  navigation: PrivacyScreenNavigationProp;
}

/** Why the delete step was refused, as shown. */
interface DeleteFailure {
  /** Shown with the password field rather than in the box. */
  readonly field: boolean;
  readonly message: string;
  /** RECENT_SIGN_IN_REQUIRED: the box offers "Sign in again". */
  readonly signInAgain: boolean;
}

/**
 * What each re-authentication refusal shows, typed over the shared list so a
 * code added there does not compile here until it has copy.
 */
const DELETE_FAILURE_BY_CODE: Readonly<
  Record<AccountDeletionErrorCode, { field: boolean; key: string; signInAgain: boolean }>
> = Object.freeze({
  CURRENT_PASSWORD_INCORRECT: {
    field: true,
    key: 'profile.deleteAccountStep.errors.passwordIncorrect',
    signInAgain: false,
  },
  RECENT_SIGN_IN_REQUIRED: {
    field: false,
    key: 'profile.deleteAccountStep.errors.recentSignInRequired',
    signInAgain: true,
  },
  REAUTH_TEMPORARILY_LOCKED: {
    field: false,
    key: 'profile.deleteAccountStep.errors.locked',
    signInAgain: false,
  },
});

/** The rejection deleteAccountAsync hands back (DeleteAccountRejection), read defensively. */
interface Refusal {
  message?: unknown;
  errorCode?: unknown;
  status?: unknown;
}

const deletionErrorCode = (refusal: Refusal | undefined): AccountDeletionErrorCode | undefined =>
  ACCOUNT_DELETION_ERROR_CODES.find(known => known === refusal?.errorCode);

export const PrivacyScreen: React.FC<PrivacyScreenProps> = ({ navigation: _navigation }) => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  // The website has the same pages in every app language; open the reader's.
  const siteLocale = ['en', 'fr', 'ar'].includes(i18n.language) ? i18n.language : 'en';
  const [isExporting, setIsExporting] = useState(false);
  const dispatch = useAppDispatch();
  // The restored identity: how the account signs in does not change while
  // this screen is open, so the stored copy is enough (no /auth/me read).
  const authProvider = useAppSelector(state => state.auth.user?.authProvider);

  /** The delete step: open, what is typed, and why the last attempt failed. */
  const [deleteStepOpen, setDeleteStepOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [linkedPassword, setLinkedPassword] = useState(false);
  const [deleteFailure, setDeleteFailure] = useState<DeleteFailure | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  // Only an account known to be local is asked from the start; any other
  // (social, or a stored user with no authProvider) once the server says so.
  const askPassword = authProvider === 'local' || linkedPassword;

  const { account } = useLoyalty();
  const [consentModalVisible, setConsentModalVisible] = useState(false);

  /*
   * "Download my data" was a button wired to `() => {}`: it did nothing. It
   * now requests the export the backend already serves and opens the share
   * sheet. Android's share intent is bounded by the Binder transaction limit
   * (about 1 MB), so an export beyond a safe size is refused with a message
   * instead of crashing the app with TransactionTooLargeException.
   */
  const handleExportData = useCallback(async () => {
    setIsExporting(true);
    try {
      const data = await privacyService.exportMyData();
      const message = JSON.stringify(data, null, 2);
      if (message.length > MAX_SHARE_CHARS) {
        showAlert(t('profile.exportFailedTitle'), t('profile.exportTooLargeBody'), undefined, {
          type: 'error',
        });
        return;
      }
      await Share.share({ title: t('profile.myDataTitle'), message });
    } catch {
      showAlert(t('profile.exportFailedTitle'), t('profile.exportFailedBody'), undefined, {
        type: 'error',
      });
    } finally {
      setIsExporting(false);
    }
  }, [t]);

  /** "Delete account": the confirm step opens in place of the button. */
  const handleDeleteAccount = useCallback(() => {
    setDeleteStepOpen(true);
    setPassword('');
    setDeleteFailure(null);
  }, []);

  const closeDeleteStep = useCallback(() => {
    setDeleteStepOpen(false);
    setPassword('');
    setDeleteFailure(null);
  }, []);

  const changePassword = useCallback((text: string) => {
    setPassword(text);
    setDeleteFailure(null);
  }, []);

  /**
   * A refused deletion leaves the user signed in here, with the step open:
   * say why in the step. A re-authentication refusal has its own copy; any
   * other is the server's sentence (sent in the reader's language) or the
   * app's own key, resolved here.
   */
  const onDeleteRefused = useCallback(
    (refusal: Refusal | undefined) => {
      const code = deletionErrorCode(refusal);
      if (code === 'CURRENT_PASSWORD_INCORRECT' && !askPassword) {
        // An account with a linked password: ask for it now.
        setLinkedPassword(true);
        setDeleteFailure({
          field: false,
          message: t('profile.deleteAccountStep.passwordNeeded'),
          signInAgain: false,
        });
        return;
      }
      if (code !== undefined) {
        const known = DELETE_FAILURE_BY_CODE[code];
        setDeleteFailure({
          field: known.field,
          message: t(known.key),
          signInAgain: known.signInAgain,
        });
        return;
      }
      if (refusal?.status === 429) {
        // The route's own rate limit (TOO_MANY_REQUESTS), mapped by status.
        setDeleteFailure({
          field: false,
          message: t('profile.deleteAccountStep.errors.tooManyRequests'),
          signInAgain: false,
        });
        return;
      }
      const reason = typeof refusal?.message === 'string' ? refusal.message : undefined;
      setDeleteFailure({
        field: false,
        message: `${t('profile.deleteFailedTitle')}\n${resolveAuthError(t, reason) ?? t('errors.generic')}`,
        signInAgain: false,
      });
    },
    [askPassword, t],
  );

  const confirmDelete = useCallback(() => {
    const input = askPassword ? { currentPassword: password } : undefined;
    // Never kept past the attempt, whatever its answer.
    setPassword('');
    setDeleteFailure(null);
    setDeleting(true);
    dispatch(deleteAccountAsync(input))
      .unwrap()
      .then(
        () => undefined,
        (refusal: unknown) => onDeleteRefused(refusal as Refusal | undefined),
      )
      .finally(() => setDeleting(false));
  }, [askPassword, dispatch, onDeleteRefused, password]);

  // RECENT_SIGN_IN_REQUIRED: the app's sign-out; RootNavigator then shows
  // sign-in. A failed logout still clears the session.
  const handleSignInAgain = useCallback(() => {
    setSigningIn(true);
    void dispatch(logoutAsync({}));
  }, [dispatch]);

  const consent = account?.leaderboardConsent;
  const consentLabel = !consent?.given
    ? t('profile.consentNotSet')
    : consent.showRealName
      ? t('profile.consentRealName')
      : t('profile.consentAnonymous');

  return (
    <KeyboardAvoidingView
      // iOS does not resize the window for the keyboard: without this the
      // delete step's password field sits under it. Android resizes itself.
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.container, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps='handled'>
        <Card style={styles.card}>
          <Text variant='screenTitle' style={styles.title}>
            {t('navigation.privacyData')}
          </Text>

          {/* ── Legal Documents ── */}
          <View style={styles.section}>
            <Text variant='sectionTitle' style={styles.sectionTitle}>
              {t('profile.legal')}
            </Text>
            <Pressable
              style={[styles.settingRow, { borderColor: BORDER }]}
              onPress={() => {
                void Linking.openURL(`https://toofreshtowaste.com/${siteLocale}/privacy-policy`);
              }}
              accessibilityRole='link'
              accessibilityLabel={t('profile.a11yViewPrivacyPolicy')}
              accessibilityHint={t('common.a11yOpenLinkHint')}
            >
              <View style={styles.settingLeft}>
                <Text variant='sectionTitle' style={styles.settingIcon}>
                  🔒
                </Text>
                <Text variant='cardTitle' color='primary'>
                  {t('profile.privacyPolicy')}
                </Text>
              </View>
              <Text variant='button' style={[styles.editLabel, { color: PRIMARY }]}>
                {t('profile.view')}
              </Text>
            </Pressable>
            <Pressable
              style={[styles.settingRow, styles.settingRowTop, { borderColor: BORDER }]}
              onPress={() => {
                void Linking.openURL(
                  `https://toofreshtowaste.com/${siteLocale}/terms-and-conditions`,
                );
              }}
              accessibilityRole='link'
              accessibilityLabel={t('profile.a11yViewTerms')}
              accessibilityHint={t('common.a11yOpenLinkHint')}
            >
              <View style={styles.settingLeft}>
                <Text variant='sectionTitle' style={styles.settingIcon}>
                  📄
                </Text>
                <Text variant='cardTitle' color='primary'>
                  {t('profile.termsConditions')}
                </Text>
              </View>
              <Text variant='button' style={[styles.editLabel, { color: PRIMARY }]}>
                {t('profile.view')}
              </Text>
            </Pressable>
          </View>

          {/* ── Leaderboard Display ── */}
          <View style={styles.section}>
            <Text variant='sectionTitle' style={styles.sectionTitle}>
              {t('profile.leaderboardDisplay')}
            </Text>
            <Pressable
              style={[styles.settingRow, { borderColor: BORDER }]}
              onPress={() => setConsentModalVisible(true)}
              accessibilityRole='button'
              accessibilityLabel={t('profile.a11yEditLeaderboardDisplay')}
              accessibilityHint={t('profile.a11yEditLeaderboardHint')}
            >
              <View style={styles.settingLeft}>
                <Text variant='sectionTitle' style={styles.settingIcon}>
                  🏆
                </Text>
                <View>
                  <Text variant='cardTitle' color='primary'>
                    {t('profile.communityLeaderboard')}
                  </Text>
                  <Text variant='body.small' color='secondary'>
                    {consentLabel}
                  </Text>
                </View>
              </View>
              <Text variant='button' style={[styles.editLabel, { color: PRIMARY }]}>
                {t('common.edit')}
              </Text>
            </Pressable>
          </View>

          {/* ── Heroes Wall ── (the same switches as the Profile tab's Privacy card) */}
          <View style={styles.section}>
            <Text variant='sectionTitle' style={styles.sectionTitle}>
              {t('profile.heroWallTitle')}
            </Text>
            <HeroWallSettings />
          </View>

          {/* ── Danger Zone ── */}
          <Card style={styles.dangerZone}>
            <Text variant='sectionTitle' style={styles.dangerTitle}>
              {t('profile.dangerZone')}
            </Text>
            <Button
              variant='outline'
              size='md'
              onPress={handleExportData}
              loading={isExporting}
              disabled={isExporting}
              style={[styles.button, { borderColor: theme.colors.error }]}
              textStyle={{ color: theme.colors.error }}
            >
              {t('profile.downloadMyData')}
            </Button>
            {deleteStepOpen ? (
              <View style={styles.button}>
                <Text variant='cardTitle' style={{ color: theme.colors.error }}>
                  {t('profile.deleteAccountTitle')}
                </Text>
                <ReauthConfirmStep
                  testID='delete-account-step'
                  message={
                    askPassword
                      ? `${t('profile.deleteAccountBody')}\n\n${t('profile.deleteAccountStep.passwordPrompt')}`
                      : t('profile.deleteAccountBody')
                  }
                  askPassword={askPassword}
                  password={password}
                  onChangePassword={changePassword}
                  fieldError={deleteFailure?.field === true ? deleteFailure.message : undefined}
                  notice={
                    deleteFailure === null || deleteFailure.field ? null : (
                      <ReauthNotice
                        testID='delete-account-error'
                        message={deleteFailure.message}
                        onSignInAgain={deleteFailure.signInAgain ? handleSignInAgain : undefined}
                        signingIn={signingIn}
                      />
                    )
                  }
                  confirmLabel={t('common.delete')}
                  onConfirm={confirmDelete}
                  onCancel={closeDeleteStep}
                  busy={deleting}
                />
              </View>
            ) : (
              <Button
                variant='outline'
                size='md'
                onPress={handleDeleteAccount}
                style={[styles.button, { borderColor: theme.colors.error }]}
                textStyle={{ color: theme.colors.error }}
                testID='delete-account'
              >
                {t('profile.deleteAccount')}
              </Button>
            )}
          </Card>
        </Card>
      </ScrollView>

      <PrivacyConsentModal
        visible={consentModalVisible}
        onConsentSaved={() => setConsentModalVisible(false)}
      />
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: { padding: 16 },
  card: { padding: sp[5] },
  title: { marginBottom: 24 },

  // ── Leaderboard section ──
  section: { marginBottom: 24 },
  sectionTitle: { marginBottom: sp[3] },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderRadius: 12,
  },
  settingLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp[3],
    flex: 1,
  },
  settingRowTop: { marginTop: 8 },
  settingIcon: {},
  editLabel: {},

  // ── Danger zone ──
  dangerZone: {
    padding: 16,
    borderWidth: 1,
    borderColor: DANGER_BORDER,
  },
  dangerTitle: { marginBottom: sp[3] },
  button: { marginTop: sp[3] },
});
