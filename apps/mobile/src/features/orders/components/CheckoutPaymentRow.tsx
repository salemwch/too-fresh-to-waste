/**
 * One way to pay (DESIGN.md §19-E44), saying who is paid: "Cash at pickup / You
 * pay the shop directly". With a single way to pay there is nothing to choose,
 * so the row is shown as chosen and is not a control.
 */

import React from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';

import { Icon, Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { typographyTokens } from '@/design-system/tokens/typography';

import { useChoicePop } from '../hooks/useCheckoutMotion';

import { CHECKOUT_ART_TINT, CheckoutArt } from './CheckoutArt';

const { base } = colorTokens;
const { base: sp, radius } = spacingTokens;
const { fontSize } = typographyTokens;

const ART_TILE = 44;
const ART_SIZE = 32;
const RADIO = 22;
const RADIO_DOT = 12;
const REACT_DISTANCE = 6;

interface CheckoutPaymentRowProps {
  art: 'cash' | 'card';
  title: string;
  detail: string;
  selected: boolean;
  /** Absent when this is the only way to pay. */
  onPress?: () => void;
  accessibilityHint: string;
  reduceMotion: boolean;
  divided?: boolean;
  testID?: string;
}

export const CheckoutPaymentRow: React.FC<CheckoutPaymentRowProps> = ({
  art,
  title,
  detail,
  selected,
  onPress,
  accessibilityHint,
  reduceMotion,
  divided = false,
  testID,
}) => {
  // A row with nothing to tap never pops: it only becomes the chosen one when
  // the other way to pay is withdrawn, which is not the user's choice.
  const { scale, reaction } = useChoicePop(selected, reduceMotion || !onPress);
  const lift = reaction.interpolate({ inputRange: [0, 1], outputRange: [0, -REACT_DISTANCE] });

  const content = (
    <>
      <View style={[styles.artTile, { backgroundColor: CHECKOUT_ART_TINT[art] }]}>
        <Animated.View style={{ transform: [{ translateY: lift }] }}>
          <CheckoutArt name={art} size={ART_SIZE} />
        </Animated.View>
      </View>
      <View style={styles.text}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.detail}>{detail}</Text>
      </View>
      {onPress ? (
        <View style={[styles.radio, selected && styles.radioSelected]}>
          {selected && <View style={styles.radioDot} />}
        </View>
      ) : (
        <Icon name='checkmark' family='Ionicons' size={22} color={base.primary[500]} />
      )}
    </>
  );

  return (
    <Animated.View style={[divided && styles.divided, { transform: [{ scale }] }]}>
      {onPress ? (
        <Pressable
          testID={testID}
          onPress={onPress}
          accessibilityRole='radio'
          accessibilityState={{ checked: selected }}
          accessibilityLabel={`${title}, ${detail}`}
          accessibilityHint={accessibilityHint}
          style={styles.row}
        >
          {content}
        </Pressable>
      ) : (
        <View
          testID={testID}
          accessible
          accessibilityLabel={`${title}, ${detail}`}
          accessibilityHint={accessibilityHint}
          style={styles.row}
        >
          {content}
        </View>
      )}
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  divided: { borderTopWidth: 1, borderTopColor: base.neutral[300] },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.md,
    paddingVertical: sp.sm,
    paddingHorizontal: sp.md,
  },
  artTile: {
    width: ART_TILE,
    height: ART_TILE,
    borderRadius: radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { flex: 1, minWidth: 0 },
  title: { fontSize: fontSize.base, fontWeight: '600', color: base.neutral[900] },
  detail: { fontSize: fontSize.sm, color: base.neutral[700] },
  radio: {
    width: RADIO,
    height: RADIO,
    borderRadius: radius.full,
    borderWidth: 2,
    borderColor: base.neutral[600],
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioSelected: { borderColor: base.primary[500] },
  radioDot: {
    width: RADIO_DOT,
    height: RADIO_DOT,
    borderRadius: radius.full,
    backgroundColor: base.primary[500],
  },
});
