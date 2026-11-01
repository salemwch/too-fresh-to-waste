/**
 * SkeletonCheckoutScreen - the loading shape of checkout design C
 * (DESIGN.md §19-E44): hero, sheet, the two choice tiles, the shop card, the
 * payment row and the footer button, at the sizes the screen draws them, so the
 * offer arriving does not make the layout jump. The close button is the real
 * one: checkout has no navigator header, so it is the way out while loading.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/design-system/components/atoms';
import {
  SkeletonBox,
  useShimmerAnimation,
  useSkeletonReveal,
} from '@/design-system/components/atoms/ShimmerBlock';
import { shadowTokens } from '@/design-system/tokens/shadows';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp, radius } = spacingTokens;
const { base } = colorTokens;

/* The screen's own sizes (CheckoutScreen.styles.ts). */
const HERO_HEIGHT = 170;
const SHEET_OVERLAP = 32;
const HERO_ART = 112;
const SLOT_ART = 32;
const ROUND_BUTTON = 44;
const STORE_NAME_LINE = 30;
const PRICE_LINE = 40;
const TILE_HEIGHT = 132;
const ADDRESS_HEIGHT = 76;
const PAYMENT_HEIGHT = 60;
const CTA_HEIGHT = 48;

interface SkeletonCheckoutScreenProps {
  onClose: () => void;
}

export const SkeletonCheckoutScreen: React.FC<SkeletonCheckoutScreenProps> = ({ onClose }) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const anim = useShimmerAnimation('pulse');

  const reveal = useSkeletonReveal();

  return (
    <View style={styles.container}>
      <View
        style={[styles.container, reveal.style]}
        accessibilityElementsHidden={reveal.accessibilityElementsHidden}
        importantForAccessibility={reveal.importantForAccessibility}
        accessible
        accessibilityRole='progressbar'
        accessibilityLabel={t('common.a11yLoading')}
        accessibilityHint={t('common.a11yLoadingHint')}
        testID='checkout-skeleton'
      >
        <ScrollView scrollEnabled={false} contentContainerStyle={styles.scroll}>
          <View style={[styles.hero, { height: HERO_HEIGHT + insets.top, paddingTop: insets.top }]}>
            <SkeletonBox
              animValue={anim}
              width={HERO_ART}
              height={HERO_ART}
              borderRadius={radius.xl}
            />
          </View>
          <View style={styles.sheet}>
            <SkeletonBox animValue={anim} width={96} height={12} />
            <SkeletonBox
              animValue={anim}
              width='70%'
              height={STORE_NAME_LINE}
              style={styles.gapSm}
            />
            <View style={styles.row}>
              <SkeletonBox animValue={anim} width={SLOT_ART} height={SLOT_ART} />
              <View style={styles.grow}>
                <SkeletonBox animValue={anim} width='55%' height={12} />
                <SkeletonBox animValue={anim} width='40%' height={12} style={styles.gapXs} />
              </View>
            </View>
            <View style={styles.between}>
              <SkeletonBox animValue={anim} width={140} height={PRICE_LINE} />
              <SkeletonBox animValue={anim} width={110} height={20} borderRadius={radius.full} />
            </View>

            <SkeletonBox animValue={anim} width={120} height={12} style={styles.gapLg} />
            <View style={styles.tiles}>
              <View style={styles.grow}>
                <SkeletonBox
                  animValue={anim}
                  width='100%'
                  height={TILE_HEIGHT}
                  borderRadius={radius.xl}
                />
              </View>
              <View style={styles.grow}>
                <SkeletonBox
                  animValue={anim}
                  width='100%'
                  height={TILE_HEIGHT}
                  borderRadius={radius.xl}
                />
              </View>
            </View>
            <SkeletonBox
              animValue={anim}
              width='100%'
              height={ADDRESS_HEIGHT}
              borderRadius={radius.lg}
              style={styles.gapSm}
            />

            <SkeletonBox animValue={anim} width={90} height={12} style={styles.gapLg} />
            <SkeletonBox
              animValue={anim}
              width='100%'
              height={PAYMENT_HEIGHT}
              borderRadius={radius.lg}
              style={styles.gapSm}
            />
          </View>
        </ScrollView>
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, sp.md) }]}>
          <SkeletonBox animValue={anim} width='100%' height={CTA_HEIGHT} borderRadius={radius.md} />
        </View>
      </View>
      {/* Outside the progressbar, so it stays a button a screen reader can reach. */}
      <View style={[styles.topNav, { top: insets.top + sp.sm }]}>
        <Pressable
          testID='checkout-skeleton-close'
          onPress={onClose}
          accessibilityRole='button'
          accessibilityLabel={t('common.close')}
          accessibilityHint={t('checkout.a11yCloseHint')}
          style={styles.roundButton}
        >
          <Icon name='close' family='Ionicons' size={22} color={base.neutral[900]} />
        </Pressable>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: base.neutral[0] },
  scroll: { flexGrow: 1 },
  topNav: { position: 'absolute', left: sp.md, right: sp.md, flexDirection: 'row' },
  roundButton: {
    width: ROUND_BUTTON,
    height: ROUND_BUTTON,
    borderRadius: radius.full,
    backgroundColor: base.neutral[0],
    alignItems: 'center',
    justifyContent: 'center',
    ...shadowTokens.cross.sm,
  },
  hero: {
    height: HERO_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: SHEET_OVERLAP,
    backgroundColor: base.primary[50],
  },
  sheet: {
    flexGrow: 1,
    marginTop: -SHEET_OVERLAP,
    backgroundColor: base.neutral[0],
    borderTopLeftRadius: radius['3xl'],
    borderTopRightRadius: radius['3xl'],
    paddingTop: sp.lg,
    paddingHorizontal: sp.md,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: sp.sm, marginTop: sp.sm },
  between: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: sp.md,
  },
  tiles: { flexDirection: 'row', gap: sp.sm, marginTop: sp.sm },
  grow: { flex: 1 },
  gapXs: { marginTop: sp.xs },
  gapSm: { marginTop: sp.sm },
  gapLg: { marginTop: sp.lg },
  footer: {
    paddingTop: sp.sm,
    paddingHorizontal: sp.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: base.neutral[300],
  },
});
