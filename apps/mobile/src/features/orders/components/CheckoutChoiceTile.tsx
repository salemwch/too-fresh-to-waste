/**
 * A Pickup / Delivery tile (DESIGN.md §19-E44): the drawing on its tint, the
 * choice and one line of detail. Chosen: `primary` border on `primary[50]` with
 * a tick. When the user picks it, the tile springs and the drawing reacts - the
 * scooter drives on, the shop hops - and nothing moves on first render.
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

const ART_TILE = 56;
const ART_SIZE = 44;
const TICK = 22;
/** How far the drawing moves when it reacts. */
const REACT_DISTANCE = 6;

interface CheckoutChoiceTileProps {
  art: 'shop' | 'scooter';
  label: string;
  detail: string;
  selected: boolean;
  onPress: () => void;
  accessibilityHint: string;
  reduceMotion: boolean;
  /** The scooter faces the reading direction. */
  rtl: boolean;
  testID?: string;
}

export const CheckoutChoiceTile: React.FC<CheckoutChoiceTileProps> = ({
  art,
  label,
  detail,
  selected,
  onPress,
  accessibilityHint,
  reduceMotion,
  rtl,
  testID,
}) => {
  const { scale, reaction } = useChoicePop(selected, reduceMotion);

  // Flipped first, so "forward" is the reading direction in both.
  const reactionTransform =
    art === 'scooter'
      ? [
          { scaleX: rtl ? -1 : 1 },
          {
            translateX: reaction.interpolate({
              inputRange: [0, 1],
              outputRange: [0, REACT_DISTANCE],
            }),
          },
        ]
      : [
          {
            translateY: reaction.interpolate({
              inputRange: [0, 1],
              outputRange: [0, -REACT_DISTANCE],
            }),
          },
        ];

  return (
    <Animated.View style={[styles.wrap, { transform: [{ scale }] }]}>
      <Pressable
        testID={testID}
        onPress={onPress}
        accessibilityRole='radio'
        accessibilityState={{ checked: selected }}
        accessibilityLabel={`${label}, ${detail}`}
        accessibilityHint={accessibilityHint}
        style={[styles.tile, selected && styles.tileSelected]}
      >
        {selected && (
          <View style={styles.tick} testID={testID ? `${testID}-tick` : undefined}>
            <Icon name='checkmark' family='Ionicons' size={14} color={base.neutral[0]} />
          </View>
        )}
        <View style={[styles.artTile, { backgroundColor: CHECKOUT_ART_TINT[art] }]}>
          <Animated.View style={{ transform: reactionTransform }}>
            <CheckoutArt name={art} size={ART_SIZE} />
          </Animated.View>
        </View>
        <Text style={[styles.label, selected && styles.labelSelected]}>{label}</Text>
        <Text style={styles.detail}>{detail}</Text>
      </Pressable>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  tile: {
    alignItems: 'center',
    gap: sp.xs,
    paddingTop: sp.md,
    paddingBottom: sp.sm,
    paddingHorizontal: sp.sm,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: base.neutral[300],
    backgroundColor: base.neutral[0],
  },
  tileSelected: {
    borderWidth: 2,
    borderColor: base.primary[500],
    backgroundColor: base.primary[50],
  },
  tick: {
    position: 'absolute',
    top: sp.sm,
    end: sp.sm,
    width: TICK,
    height: TICK,
    borderRadius: radius.full,
    backgroundColor: base.primary[500],
    alignItems: 'center',
    justifyContent: 'center',
  },
  artTile: {
    width: ART_TILE,
    height: ART_TILE,
    borderRadius: radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: { fontSize: fontSize.base, fontWeight: '600', color: base.neutral[900] },
  labelSelected: { color: base.primary[500] },
  detail: { fontSize: fontSize.sm, color: base.neutral[700], textAlign: 'center' },
});
