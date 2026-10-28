/**
 * SpotLockedInModal - the one-time "Spot locked in" moment (concept D).
 *
 * Opens once per season, the first time the player is both qualified (the
 * season's bag minimum saved) and among the would-be grand prize winners. The
 * server remembers that it was shown (`lockedInSeen`), so a reinstall or a
 * second phone does not show it again; the screen decides when it opens
 * (`shouldShowLockedIn`).
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Pressable, StyleSheet, View } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { spacingTokens } from '@/design-system/tokens/spacing';

import {
  BG_DARK,
  GOLD_15,
  HANDLE_GREY,
  OVERLAY,
  SURFACE,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
  TEXT_WHITE,
} from '../../constants/palette';

const { base: sp, radius } = spacingTokens;

/** Minimum bottom padding when the device has no home indicator. */
const MIN_BOTTOM_PAD = 24;

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: OVERLAY, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: SURFACE,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 24,
    paddingTop: sp[3],
    alignItems: 'center',
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: HANDLE_GREY,
    marginBottom: sp[5],
  },
  badge: {
    width: 64,
    height: 64,
    borderRadius: radius.full,
    backgroundColor: GOLD_15,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: sp.md,
  },
  badgeIcon: {},
  title: {
    color: TEXT_PRIMARY,
    textAlign: 'center',
    marginBottom: sp.sm,
  },
  body: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
    marginBottom: sp[5],
  },
  btn: {
    alignSelf: 'stretch',
    backgroundColor: BG_DARK,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  btnTxt: { color: TEXT_WHITE },
});

interface SpotLockedInModalProps {
  visible: boolean;
  onClose: () => void;
  /** How many qualified players win the grand prize this season. */
  recipientCount: number;
}

export const SpotLockedInModal: React.FC<SpotLockedInModalProps> = ({
  visible,
  onClose,
  recipientCount,
}) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const bottomPad = Math.max(insets.bottom, MIN_BOTTOM_PAD);

  return (
    <Modal
      visible={visible}
      transparent
      animationType='slide'
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable style={styles.overlay} onPress={onClose} accessible={false}>
        <Pressable
          accessible={false}
          style={[styles.sheet, { paddingBottom: bottomPad }]}
          onPress={() => undefined}
          testID='spot-locked-in-sheet'
        >
          <View style={styles.handle} />
          <View style={styles.badge}>
            <Text variant='stat' style={styles.badgeIcon}>
              🏆
            </Text>
          </View>
          <Text variant='sectionTitle' style={styles.title} accessibilityRole='header'>
            {t('leaderboard.lockedInSheetTitle')}
          </Text>
          <Text variant='body.medium' style={styles.body}>
            {t('leaderboard.lockedInSheetBody', { count: recipientCount })}
          </Text>
          <Pressable style={styles.btn} onPress={onClose} accessibilityRole='button'>
            <Text variant='button' style={styles.btnTxt}>
              {t('leaderboard.lockedInSheetCta')}
            </Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
};
