/**
 * ReferralBottomSheet
 * Bottom sheet for sharing the user's referral link.
 *
 * Actions: Copy to clipboard, native Share, WhatsApp deep-link.
 * The link comes from the query cache (useReferralLink), read ahead by the
 * Loyalty screen; past 300 ms of waiting a skeleton shows, and a failure the
 * error state.
 *
 * Rationale: Modal-based bottom sheet avoids adding a third-party
 * bottom-sheet library for a single use-case.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Modal, Pressable, Share, Linking, Alert, Platform } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';

import { Card, Icon, Text } from '@/design-system/components/atoms';
import {
  SkeletonBox,
  useShimmerAnimation,
  useSkeletonReveal,
} from '@/design-system/components/atoms/ShimmerBlock';
import { useTheme } from '@/design-system/providers';
import { colorTokens } from '@/design-system/tokens/colors';

import { useReferralLink } from '../hooks/useReferralLink';

// ---------------------------------------------------------------------------
// Constants (matching StreakCard palette for visual cohesion)
// ---------------------------------------------------------------------------

const SURFACE_MUTED = colorTokens.base.neutral[100];
const COPIED_BG = '#D1FAE5';
const COPIED_FG = colorTokens.base.success[500];
const WHATSAPP_BG = '#D4EDDA';
const WHATSAPP_FG = '#25D366';
const HANDLE_COLOR = colorTokens.base.neutral[300];

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface ReferralBottomSheetProps {
  visible: boolean;
  onClose: () => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/** Three share actions (copy, share, WhatsApp), as drawn below. */
const SKELETON_ACTIONS = 3;
/** An action tile: 24 icon + 4 gap + a label line, inside actionBtn's 8 + 8 padding. */
const SKELETON_ACTION_HEIGHT = 8 + 24 + 4 + 16 + 8;
/** The link line inside the outlined card. */
const SKELETON_LINK_HEIGHT = 20;

/** The link card and the share actions while the link loads; unseen for its first 300 ms. */
const ReferralSkeleton: React.FC = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const anim = useShimmerAnimation('pulse');
  const reveal = useSkeletonReveal();
  const color = theme.colors.outlineVariant;
  return (
    <View
      testID='referral-skeleton'
      style={reveal.style}
      accessibilityElementsHidden={reveal.accessibilityElementsHidden}
      importantForAccessibility={reveal.importantForAccessibility}
      accessible
      accessibilityRole='progressbar'
      accessibilityLabel={t('common.a11yLoading')}
      accessibilityHint={t('common.a11yLoadingHint')}
    >
      <Card variant='outlined' style={styles.linkCard}>
        <SkeletonBox animValue={anim} width='100%' height={SKELETON_LINK_HEIGHT} color={color} />
      </Card>
      <View style={styles.actions}>
        {Array.from({ length: SKELETON_ACTIONS }, (_, index) => (
          <SkeletonBox
            key={index}
            animValue={anim}
            width={styles.actionBtn.minWidth}
            height={SKELETON_ACTION_HEIGHT}
            borderRadius={styles.actionBtn.borderRadius}
            color={color}
          />
        ))}
      </View>
    </View>
  );
};

export const ReferralBottomSheet: React.FC<ReferralBottomSheetProps> = ({ visible, onClose }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  // Usually already cached: the Loyalty screen reads it ahead (usePrefetchReferralLink).
  const linkQuery = useReferralLink(visible);
  const referralLink = linkQuery.data ?? null;
  const loading = linkQuery.isLoading;
  const [copied, setCopied] = useState(false);

  // Auto-reset the "copied" label after 2 seconds
  useEffect(() => {
    if (copied) {
      const timeout = setTimeout(() => setCopied(false), 2000);
      return () => clearTimeout(timeout);
    }
    return undefined;
  }, [copied]);

  const handleCopy = useCallback(() => {
    if (!referralLink) return;
    Clipboard.setString(referralLink);
    setCopied(true);
  }, [referralLink]);

  const handleShare = useCallback(async () => {
    if (!referralLink) return;
    try {
      await Share.share({
        message: t('loyalty.referralShareMessage', { link: referralLink }),
      });
    } catch {
      // User cancelled or share failed — nothing to handle
    }
  }, [referralLink, t]);

  const handleWhatsApp = useCallback(async () => {
    if (!referralLink) return;
    const message = encodeURIComponent(t('loyalty.referralShareMessage', { link: referralLink }));
    const url = `whatsapp://send?text=${message}`;
    const canOpen = await Linking.canOpenURL(url);
    if (canOpen) {
      await Linking.openURL(url);
    } else {
      Alert.alert(t('loyalty.whatsappMissingTitle'), t('loyalty.whatsappMissingBody'));
    }
  }, [referralLink, t]);

  return (
    <Modal visible={visible} transparent animationType='slide' onRequestClose={onClose}>
      <Pressable
        style={styles.overlay}
        onPress={onClose}
        accessibilityRole='button'
        accessibilityLabel={t('common.close')}
        accessibilityHint={t('loyalty.a11yCloseReferralHint')}
      >
        <Pressable
          style={[styles.sheet, { backgroundColor: theme.colors.surface }]}
          accessibilityRole='none'
          onPress={() => {
            // Prevent dismiss when tapping inside the sheet
          }}
        >
          <View style={styles.handle} />

          <Text variant='sectionTitle' style={styles.title}>
            {t('loyalty.referEarnTitle')}
          </Text>
          <Text variant='body.medium' color='secondary' style={styles.subtitle}>
            {t('loyalty.referEarnBody')}
          </Text>

          {loading ? (
            <ReferralSkeleton />
          ) : referralLink ? (
            <>
              <Card variant='outlined' style={styles.linkCard}>
                <Text
                  variant='body.medium'
                  weight='medium'
                  numberOfLines={1}
                  style={styles.linkText}
                >
                  {referralLink}
                </Text>
              </Card>

              <View style={styles.actions}>
                {/* Copy */}
                <Pressable
                  style={[
                    styles.actionBtn,
                    { backgroundColor: copied ? COPIED_BG : SURFACE_MUTED },
                  ]}
                  onPress={handleCopy}
                  accessibilityLabel={
                    copied ? t('loyalty.a11yLinkCopied') : t('loyalty.a11yCopyReferralLink')
                  }
                  accessibilityHint={t('loyalty.a11yCopyLinkHint')}
                  accessibilityRole='button'
                >
                  <Icon
                    name={copied ? 'checkmark-circle' : 'copy-outline'}
                    family='Ionicons'
                    size={24}
                    color={copied ? COPIED_FG : theme.colors.onBackground}
                  />
                  <Text variant='label.medium' style={styles.actionLabel}>
                    {copied ? t('loyalty.copied') : t('loyalty.copy')}
                  </Text>
                </Pressable>

                {/* Share */}
                <Pressable
                  style={[styles.actionBtn, { backgroundColor: SURFACE_MUTED }]}
                  onPress={() => {
                    handleShare().catch(() => undefined);
                  }}
                  accessibilityLabel={t('loyalty.a11yShareLink')}
                  accessibilityHint={t('loyalty.a11yShareLinkHint')}
                  accessibilityRole='button'
                >
                  <Icon
                    name='share-social-outline'
                    family='Ionicons'
                    size={24}
                    color={theme.colors.onBackground}
                  />
                  <Text variant='label.medium' style={styles.actionLabel}>
                    {t('loyalty.share')}
                  </Text>
                </Pressable>

                {/* WhatsApp */}
                <Pressable
                  style={[styles.actionBtn, { backgroundColor: WHATSAPP_BG }]}
                  onPress={() => {
                    handleWhatsApp().catch(() => undefined);
                  }}
                  accessibilityLabel={t('loyalty.a11yShareWhatsApp')}
                  accessibilityHint={t('loyalty.a11yShareWhatsAppHint')}
                  accessibilityRole='button'
                >
                  <Icon name='logo-whatsapp' family='Ionicons' size={24} color={WHATSAPP_FG} />
                  <Text variant='label.medium' style={styles.actionLabel}>
                    WhatsApp
                  </Text>
                </Pressable>
              </View>

              <View style={styles.infoSection}>
                <View style={styles.infoRow}>
                  <Icon
                    name='person-outline'
                    family='Ionicons'
                    size={16}
                    color={colorTokens.base.primary[500]}
                  />
                  <Text variant='body.small' color='secondary' style={styles.infoText}>
                    {t('loyalty.referralFriendRule')}
                  </Text>
                </View>
                <View style={styles.infoRow}>
                  <Icon
                    name='storefront-outline'
                    family='Ionicons'
                    size={16}
                    color={colorTokens.base.primary[500]}
                  />
                  <Text variant='body.small' color='secondary' style={styles.infoText}>
                    {t('loyalty.referralBusinessRule')}
                  </Text>
                </View>
              </View>
            </>
          ) : (
            <Text variant='body.medium' color='error' style={styles.errorText}>
              {t('errors.referralLinkFailed')}
            </Text>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    paddingBottom: 40,
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: -2 },
        shadowOpacity: 0.1,
        shadowRadius: 12,
      },
      android: {
        elevation: 8,
      },
    }),
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: HANDLE_COLOR,
    alignSelf: 'center',
    marginBottom: 16,
  },
  title: {
    textAlign: 'center',
    marginBottom: 4,
  },
  subtitle: {
    textAlign: 'center',
    marginBottom: 16,
    paddingHorizontal: 8,
  },
  linkCard: {
    padding: 8,
    marginBottom: 16,
  },
  linkText: {
    textAlign: 'center',
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 16,
    marginBottom: 16,
  },
  actionBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 16,
    minWidth: 80,
  },
  actionLabel: {
    marginTop: 4,
  },
  infoSection: {
    gap: 4,
    paddingHorizontal: 4,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  infoText: {
    flex: 1,
  },
  errorText: {
    textAlign: 'center',
    marginVertical: 24,
  },
});
