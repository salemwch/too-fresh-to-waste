/**
 * ShareBagCard - on the page of the bag the link box is open for, a shortcut
 * to the Write Review sheet. Shown only while that box is open: before the
 * box loads, for any other order, and once a link is sent, there is nothing
 * to send from here, so the card is not drawn.
 */

import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Button, Card, Icon, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { useSocialPostBox } from '@/features/loyalty/hooks/useSocialPostBox';
import { isBoxOpenFor } from '@/features/loyalty/utils/socialPostBox';

const { base: sp, radius } = spacingTokens;

interface ShareBagCardProps {
  orderId: string;
  onPress: () => void;
}

const ShareBagCardComponent: React.FC<ShareBagCardProps> = ({ orderId, onPress }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const { data: box } = useSocialPostBox();

  if (!isBoxOpenFor(box, orderId)) return null;

  return (
    <Card style={styles.card} testID='share-bag-card'>
      <View style={styles.row}>
        <View style={[styles.mark, { backgroundColor: theme.colors.secondaryContainer }]}>
          <Icon
            name='videocam-outline'
            family='Ionicons'
            size={20}
            color={theme.colors.onSurface}
          />
        </View>
        <View style={styles.text}>
          <Text variant='cardTitle'>
            {t('afterPickup.share.title', { points: box.points.video })}
          </Text>
          <Text variant='body.small' color='secondary'>
            {t('afterPickup.share.body', { shop: box.order.establishmentName })}
          </Text>
        </View>
      </View>
      <Button variant='primary' size='md' fullWidth onPress={onPress}>
        {t('afterPickup.share.cta')}
      </Button>
    </Card>
  );
};

export const ShareBagCard = memo(ShareBagCardComponent);
ShareBagCardComponent.displayName = 'ShareBagCard';

const styles = StyleSheet.create({
  card: { padding: sp.md, marginBottom: sp[3], gap: sp[3] },
  row: { flexDirection: 'row', alignItems: 'center', gap: sp[3] },
  mark: {
    width: 40,
    height: 40,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { flex: 1, gap: sp.xxs },
});
