/**
 * The first-save consent sheet (owner pick: concept B, three promises), drawn
 * only: `FavoriteBackConsentHost` owns when it opens and what each answer does.
 *
 * Two faces:
 * - `ask`: the question, three promises, "Yes, tell me" and a full-size "Not
 *   now". "Next, your phone will ask..." only when Android's dialog will
 *   follow (`canAsk`), then "Change it any time in Settings."
 * - `blocked`: after "Yes" when the phone was already blocking the app's
 *   notifications, so Android cannot ask: "You're signed up", the notice, and
 *   "Open settings" / "Done".
 * - `channelOff` (Android): after "Yes" with the app's notifications allowed
 *   but the Offers channel off on the phone: "You're signed up", the channel
 *   notice, and "Open phone settings" / "Done".
 *
 * DESIGN.md §13.5: a bottom sheet, `xl` top corners, black/50 scrim,
 * `accessibilityViewIsModal`, focus moved to the title. The scrim, Android
 * Back and a swipe down on the handle all call `onDismiss`, except while the
 * phone's steps after "Yes" run. The body scrolls, so the largest font never
 * clips.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AccessibilityInfo,
  Animated,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Icon, Text } from '@/design-system/components/atoms';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { useTheme } from '@/design-system/providers';
import { shadowTokens } from '@/design-system/tokens/shadows';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { ToastHost } from '@/utils/toast';

import { OsOffNotice } from './OsOffNotice';

const { base: sp, radius, touchTarget } = spacingTokens;

const PROMISE_ICON = 20;
const PROMISE_DOT = 40;
const CHECK_ICON = 24;
const CHECK_DOT = 48;
const HANDLE_WIDTH = 32;
const HANDLE_HEIGHT = 4;

/** A drag past this many points, or a downward flick, closes the sheet. */
const SWIPE_DISTANCE = 80;
const SWIPE_VELOCITY = 0.5;

/** Whether a released drag on the handle closes the sheet. */
export function isSwipeDismiss(dy: number, vy: number): boolean {
  return dy > SWIPE_DISTANCE || (dy > 0 && vy > SWIPE_VELOCITY);
}

const PROMISES = [
  { icon: 'pricetag-outline', key: 'favoriteBack.sheet.promisePrice' },
  { icon: 'notifications-outline', key: 'favoriteBack.sheet.promiseFew' },
  { icon: 'moon-outline', key: 'favoriteBack.sheet.promiseNight' },
] as const;

type FavoriteBackSheetFace = 'ask' | 'blocked' | 'channelOff';

/** The faces after "Yes" that say what still stops the alerts, and where to fix it. */
const SIGNED_UP_FACES = {
  blocked: { scope: 'app', openSettingsKey: 'favoriteBack.osOff.openSettings' },
  channelOff: { scope: 'offersChannel', openSettingsKey: 'favoriteBack.channelOff.openSettings' },
} as const satisfies Record<
  Exclude<FavoriteBackSheetFace, 'ask'>,
  { scope: 'app' | 'offersChannel'; openSettingsKey: string }
>;

export interface FavoriteBackSheetProps {
  visible: boolean;
  face: FavoriteBackSheetFace;
  /** Android's dialog will follow "Yes": shows the "Next, your phone will ask" line. */
  canAsk: boolean;
  /**
   * The phone's own steps after "Yes" run (permission read, Android's dialog,
   * channel read): both buttons are disabled and the sheet cannot be
   * dismissed. No spinner: the steps are the phone's, and the save runs in
   * the background (`FavoriteBackConsentHost`).
   */
  pending: boolean;
  onYes: () => void;
  onNotNow: () => void;
  /** Scrim, Android Back, swipe down. */
  onDismiss: () => void;
  /** The phone's settings page for what the face says is off. */
  onOpenSettings: () => void;
  onDone: () => void;
}

export const FavoriteBackSheet = memo<FavoriteBackSheetProps>(
  ({ visible, face, canAsk, pending, onYes, onNotNow, onDismiss, onOpenSettings, onDone }) => {
    const { t } = useTranslation();
    const { colors } = useTheme();
    const styles = useStyles();
    const { bottom } = useSafeAreaInsets();
    const titleRef = useRef<React.ComponentRef<typeof Text>>(null);
    const [translateY] = useState(() => new Animated.Value(0));

    const requestDismiss = useCallback(() => {
      if (!pending) onDismiss();
    }, [pending, onDismiss]);

    // The pan handlers are made once; the latest dismiss is read through a ref.
    const dismissRef = useRef(requestDismiss);
    dismissRef.current = requestDismiss;

    const panResponder = useMemo(
      () =>
        PanResponder.create({
          onMoveShouldSetPanResponder: (_e, g) => g.dy > sp.sm && Math.abs(g.dy) > Math.abs(g.dx),
          onPanResponderMove: (_e, g) => {
            translateY.setValue(Math.max(0, g.dy));
          },
          onPanResponderRelease: (_e, g) => {
            if (isSwipeDismiss(g.dy, g.vy)) dismissRef.current();
            Animated.spring(translateY, { toValue: 0, useNativeDriver: true }).start();
          },
          onPanResponderTerminate: () => {
            Animated.spring(translateY, { toValue: 0, useNativeDriver: true }).start();
          },
        }),
      [translateY],
    );

    const focusTitle = useCallback(() => {
      if (titleRef.current) AccessibilityInfo.sendAccessibilityEvent(titleRef.current, 'focus');
    }, []);

    // The blocked face replaces the question in place: move focus to its title.
    useEffect(() => {
      if (visible) focusTitle();
    }, [visible, face, focusTitle]);

    const sheetStyle = useMemo(
      () => [styles.sheet, { paddingBottom: sp.xl + bottom, transform: [{ translateY }] }],
      [styles.sheet, bottom, translateY],
    );

    return (
      <Modal
        visible={visible}
        transparent
        animationType='slide'
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={requestDismiss}
        onShow={focusTitle}
      >
        <View style={styles.overlay}>
          {/* A sibling, not a parent, so taps inside the sheet never reach it. */}
          <Pressable
            testID='favorite-back-scrim'
            style={StyleSheet.absoluteFill}
            onPress={requestDismiss}
            accessibilityRole='button'
            accessibilityLabel={t('common.close')}
            accessibilityHint={t('common.a11yCloseModalHint')}
          />
          <Animated.View testID='favorite-back-sheet' style={sheetStyle} accessibilityViewIsModal>
            <View
              testID='favorite-back-handle'
              style={styles.handleZone}
              {...panResponder.panHandlers}
            >
              <View style={styles.handle} />
            </View>

            <ScrollView bounces={false} contentContainerStyle={styles.body}>
              {face === 'ask' ? (
                <>
                  <Text ref={titleRef} variant='sectionTitle' accessibilityRole='header'>
                    {t('favoriteBack.sheet.title')}
                  </Text>

                  <View style={styles.promises}>
                    {PROMISES.map(({ icon, key }) => (
                      <View key={key} style={styles.promise}>
                        <View style={styles.dot}>
                          <Icon
                            name={icon}
                            family='Ionicons'
                            size={PROMISE_ICON}
                            color={colors.primary}
                          />
                        </View>
                        <Text variant='body.medium' style={styles.promiseText}>
                          {t(key)}
                        </Text>
                      </View>
                    ))}
                  </View>

                  <View style={styles.actions}>
                    <Button
                      testID='favorite-back-yes'
                      variant='primary'
                      size='lg'
                      fullWidth
                      leftIcon='notifications-outline'
                      leftIconFamily='Ionicons'
                      disabled={pending}
                      onPress={onYes}
                    >
                      {t('favoriteBack.sheet.yes')}
                    </Button>
                    <Button
                      testID='favorite-back-not-now'
                      variant='outline'
                      size='lg'
                      fullWidth
                      disabled={pending}
                      onPress={onNotNow}
                    >
                      {t('favoriteBack.sheet.notNow')}
                    </Button>
                  </View>

                  <View style={styles.footer}>
                    {canAsk && (
                      <Text variant='body.small' color='secondary' align='center'>
                        {t('favoriteBack.sheet.nextStep')}
                      </Text>
                    )}
                    <Text variant='body.small' color='secondary' align='center'>
                      {t('favoriteBack.sheet.settingsNote')}
                    </Text>
                  </View>
                </>
              ) : (
                <>
                  <View style={[styles.dot, styles.checkDot]}>
                    <Icon
                      name='checkmark'
                      family='Ionicons'
                      size={CHECK_ICON}
                      color={colors.primary}
                    />
                  </View>
                  <Text ref={titleRef} variant='sectionTitle' accessibilityRole='header'>
                    {t('favoriteBack.sheet.blockedTitle')}
                  </Text>

                  <View style={styles.notice}>
                    <OsOffNotice
                      testID='favorite-back-os-off'
                      scope={SIGNED_UP_FACES[face].scope}
                    />
                  </View>

                  <View style={styles.actions}>
                    <Button
                      testID='favorite-back-open-settings'
                      variant='primary'
                      size='lg'
                      fullWidth
                      onPress={onOpenSettings}
                    >
                      {t(SIGNED_UP_FACES[face].openSettingsKey)}
                    </Button>
                    <Button
                      testID='favorite-back-done'
                      variant='ghost'
                      size='lg'
                      fullWidth
                      onPress={onDone}
                    >
                      {t('favoriteBack.sheet.done')}
                    </Button>
                  </View>
                </>
              )}
            </ScrollView>
          </Animated.View>
          {/* A Modal draws above the app's toast root: the save-failed toast needs its own. */}
          <ToastHost />
        </View>
      </Modal>
    );
  },
);

FavoriteBackSheet.displayName = 'FavoriteBackSheet';

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: c.overlay.dark,
    },
    sheet: {
      backgroundColor: c.surface,
      borderTopLeftRadius: radius.xl,
      borderTopRightRadius: radius.xl,
      paddingHorizontal: sp.lg,
      maxHeight: '92%',
      ...shadowTokens.component.modal.sheet,
    },
    handleZone: {
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: touchTarget.minimum,
    },
    handle: {
      width: HANDLE_WIDTH,
      height: HANDLE_HEIGHT,
      borderRadius: radius.full,
      backgroundColor: c.outlineVariant,
    },
    body: {
      paddingBottom: sp.xs,
    },
    promises: {
      gap: sp.md,
      marginVertical: sp.lg,
    },
    promise: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: sp.md,
    },
    dot: {
      width: PROMISE_DOT,
      height: PROMISE_DOT,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.primaryContainer,
    },
    checkDot: {
      width: CHECK_DOT,
      height: CHECK_DOT,
      marginBottom: sp.md,
    },
    promiseText: {
      flex: 1,
    },
    actions: {
      gap: sp.sm,
    },
    footer: {
      marginTop: sp[3],
      gap: sp.xxs,
    },
    notice: {
      marginTop: sp.md,
      marginBottom: sp.lg,
    },
  }),
);
