/**
 * WriteReviewSheet - every way a bag earns review points, and the link box.
 *
 * Opened from the Write Review card in My Points, from "See how" in the
 * after-pickup sheet, and from the share card on an order's page: one place to
 * send a post link, with the rules beside it. The points come from the server
 * (`box.points`); while the box loads, the rows show without them.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Icon, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { colorTokens, withAlpha } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { useSocialPostBox } from '../hooks/useSocialPostBox';

import { SocialPostLinkBox } from './SocialPostLinkBox';

import type { SocialPostPoints } from '../services/socialPostsService';

const { base: sp, radius } = spacingTokens;

/** Minimum bottom padding when the device has no home indicator. */
const MIN_BOTTOM_PAD = 24;
const OVERLAY = withAlpha(colorTokens.base.neutral[1000], 0.45);

interface EarnRow {
  key: keyof SocialPostPoints;
  icon: string;
  titleKey: string;
  bodyKey: string;
}

const EARN_ROWS: readonly EarnRow[] = [
  {
    key: 'review',
    icon: 'star-outline',
    titleKey: 'loyalty.writeReview.rateTitle',
    bodyKey: 'loyalty.writeReview.rateBody',
  },
  {
    key: 'video',
    icon: 'videocam-outline',
    titleKey: 'loyalty.writeReview.videoTitle',
    bodyKey: 'loyalty.writeReview.videoBody',
  },
  {
    key: 'photo',
    icon: 'camera-outline',
    titleKey: 'loyalty.writeReview.photoTitle',
    bodyKey: 'loyalty.writeReview.photoBody',
  },
];

const PLATFORMS = [
  { icon: 'logo-instagram', labelKey: 'loyalty.writeReview.platforms.instagram' },
  { icon: 'logo-facebook', labelKey: 'loyalty.writeReview.platforms.facebook' },
  { icon: 'logo-tiktok', labelKey: 'loyalty.writeReview.platforms.tiktok' },
  { icon: 'logo-youtube', labelKey: 'loyalty.writeReview.platforms.youtube' },
] as const;

const STEPS = [
  'loyalty.writeReview.step1',
  'loyalty.writeReview.step2',
  'loyalty.writeReview.step3',
] as const;

interface WriteReviewSheetProps {
  visible: boolean;
  onClose: () => void;
}

export const WriteReviewSheet: React.FC<WriteReviewSheetProps> = ({ visible, onClose }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { data: box } = useSocialPostBox();
  const points = box?.points;

  return (
    <Modal
      visible={visible}
      transparent
      animationType='slide'
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <Pressable
          style={[styles.overlay, { backgroundColor: OVERLAY }]}
          onPress={onClose}
          accessible={false}
        >
          <Pressable
            accessible={false}
            onPress={() => undefined}
            style={[
              styles.sheet,
              {
                backgroundColor: theme.colors.surface,
                paddingBottom: Math.max(insets.bottom, MIN_BOTTOM_PAD),
              },
            ]}
            testID='write-review-sheet'
          >
            <View style={[styles.handle, { backgroundColor: theme.colors.outlineVariant }]} />
            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps='handled'
              contentContainerStyle={styles.content}
            >
              <View style={styles.headerText}>
                <Text variant='title' size='lg' weight='bold' accessibilityRole='header'>
                  {t('loyalty.writeReview.title')}
                </Text>
                <Text size='sm' color='secondary'>
                  {t('loyalty.writeReview.intro')}
                </Text>
              </View>

              <View style={styles.rows}>
                {EARN_ROWS.map(row => (
                  <View key={row.key} style={styles.row}>
                    <View
                      style={[styles.rowIcon, { backgroundColor: theme.colors.primaryContainer }]}
                    >
                      <Icon
                        name={row.icon}
                        family='Ionicons'
                        size={20}
                        color={theme.colors.onPrimaryContainer}
                      />
                    </View>
                    <View style={styles.rowText}>
                      <Text size='sm' weight='semibold'>
                        {t(row.titleKey)}
                      </Text>
                      <Text size='xs' color='secondary'>
                        {t(row.bodyKey)}
                      </Text>
                    </View>
                    {points ? (
                      <View style={[styles.pill, { backgroundColor: theme.colors.secondary }]}>
                        <Text size='xs' weight='bold' style={{ color: theme.colors.onSecondary }}>
                          {t('loyalty.writeReview.pointsPill', { points: points[row.key] })}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ))}
              </View>

              <View
                style={[
                  styles.rules,
                  {
                    backgroundColor: theme.colors.secondaryContainer,
                    borderColor: theme.colors.secondary,
                  },
                ]}
              >
                <Text size='sm' weight='bold'>
                  {t('loyalty.writeReview.tagsTitle')}
                </Text>
                <View style={styles.tagLines}>
                  <View style={styles.tagLine}>
                    <Icon name='at' family='Ionicons' size={16} color={theme.colors.onSurface} />
                    <Text size='sm' style={styles.flexText}>
                      {t('loyalty.writeReview.tagsOurs')}
                    </Text>
                  </View>
                  <View style={styles.tagLine}>
                    <Icon
                      name='storefront-outline'
                      family='Ionicons'
                      size={16}
                      color={theme.colors.onSurface}
                    />
                    <Text size='sm' style={styles.flexText}>
                      {t('loyalty.writeReview.tagsShop')}
                    </Text>
                  </View>
                </View>
                <View style={styles.chips}>
                  {PLATFORMS.map(platform => (
                    <View
                      key={platform.icon}
                      style={[styles.chip, { backgroundColor: theme.colors.surface }]}
                    >
                      <Icon
                        name={platform.icon}
                        family='Ionicons'
                        size={14}
                        color={theme.colors.onSurface}
                      />
                      <Text size='xs' weight='semibold'>
                        {t(platform.labelKey)}
                      </Text>
                    </View>
                  ))}
                </View>
                <View style={styles.steps}>
                  {STEPS.map((stepKey, index) => (
                    <View key={stepKey} style={styles.step}>
                      <View style={[styles.stepNumber, { backgroundColor: theme.colors.primary }]}>
                        <Text size='xs' weight='bold' style={{ color: theme.colors.onPrimary }}>
                          {String(index + 1)}
                        </Text>
                      </View>
                      <Text size='sm' style={styles.flexText}>
                        {t(stepKey)}
                      </Text>
                    </View>
                  ))}
                </View>
                <Text size='xs' weight='semibold'>
                  {t('loyalty.writeReview.oneLink')}
                </Text>
              </View>

              <SocialPostLinkBox />

              <Button
                variant='ghost'
                size='md'
                fullWidth
                onPress={onClose}
                accessibilityHint={t('loyalty.writeReview.a11yCloseHint')}
              >
                {t('loyalty.writeReview.done')}
              </Button>
            </ScrollView>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: radius['3xl'],
    borderTopRightRadius: radius['3xl'],
    paddingTop: sp[3],
    maxHeight: '92%',
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    marginBottom: sp[3],
  },
  content: { paddingHorizontal: sp.lg, gap: sp.md, paddingBottom: sp.sm },
  headerText: { gap: sp.xs },
  rows: { gap: sp[3] },
  row: { flexDirection: 'row', alignItems: 'center', gap: sp[3] },
  rowIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: { flex: 1, gap: sp.xxs },
  pill: {
    borderRadius: radius.full,
    paddingHorizontal: sp.sm,
    paddingVertical: sp.xs,
  },
  rules: {
    borderWidth: 1.5,
    borderRadius: radius.xl,
    padding: sp.md,
    gap: sp[3],
  },
  tagLines: { gap: sp.xs },
  tagLine: { flexDirection: 'row', alignItems: 'center', gap: sp.sm },
  flexText: { flex: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: sp.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.xs,
    borderRadius: radius.full,
    paddingHorizontal: sp.sm,
    paddingVertical: sp.xs,
  },
  steps: { gap: sp.sm },
  step: { flexDirection: 'row', alignItems: 'center', gap: sp.sm },
  stepNumber: {
    width: 22,
    height: 22,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
