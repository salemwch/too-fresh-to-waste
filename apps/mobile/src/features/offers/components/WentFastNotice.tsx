/**
 * "It went fast": OfferDetails opened from a "saved offer is back" push, on an
 * offer that sold out before the tap. Says what happened, honestly, at the top
 * of the sheet, in the bags-left chip's coral (DESIGN.md §19-E43). The saved
 * line shows only while the offer is still saved.
 */
import IoniconsIcon from '@react-native-vector-icons/ionicons';
import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp, radius, sizing } = spacingTokens;
const { base } = colorTokens;
const INK = base.accent[700];

interface WentFastNoticeProps {
  readonly isSaved: boolean;
}

const WentFastNoticeComponent: React.FC<WentFastNoticeProps> = ({ isSaved }) => {
  const { t } = useTranslation();
  return (
    <View style={styles.notice} accessible testID='went-fast-notice'>
      <IoniconsIcon name='flash-outline' color={INK} size={sizing.icon.md} />
      <View style={styles.text}>
        <Text variant='cardTitle' style={styles.title} accessibilityRole='header'>
          {t('favoriteBack.wentFast.title')}
        </Text>
        <Text variant='body.small' style={styles.line}>
          {t('favoriteBack.wentFast.body')}
        </Text>
        {isSaved && (
          <Text variant='body.small' style={styles.line} testID='went-fast-saved'>
            {t('favoriteBack.wentFast.stillSaved')}
          </Text>
        )}
      </View>
    </View>
  );
};

export const WentFastNotice = memo(WentFastNoticeComponent);

const styles = StyleSheet.create({
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: sp.sm,
    backgroundColor: base.accent[50],
    borderWidth: 1,
    borderColor: base.accent[200],
    borderRadius: radius.lg,
    padding: sp.md,
    marginBottom: sp.md,
  },
  text: { flex: 1, minWidth: 0, gap: sp.xxs },
  title: { color: INK },
  line: { color: base.neutral[900] },
});
