/**
 * Checkout's sticker art (DESIGN.md §19-E34 revised, §19-E44): the Home rail's
 * hand-drawn style - one dark outline, flat warm fills, a soft shadow - for the
 * hero and the choice tiles. Illustrations only: never text, a button or a
 * surface. Decorative, so hidden from screen readers; the label beside each one
 * carries the meaning.
 */

import React from 'react';

import BagArt from '@/assets/images/checkout/bag.svg';
import CardArt from '@/assets/images/checkout/card.svg';
import CashArt from '@/assets/images/checkout/cash.svg';
import ClockArt from '@/assets/images/checkout/clock.svg';
import PinArt from '@/assets/images/checkout/pin.svg';
import ScooterArt from '@/assets/images/checkout/scooter.svg';
import ShopArt from '@/assets/images/checkout/shop.svg';
import { colorTokens } from '@/design-system/tokens/colors';

const ART = {
  bag: BagArt,
  card: CardArt,
  cash: CashArt,
  clock: ClockArt,
  mapPin: PinArt,
  scooter: ScooterArt,
  shop: ShopArt,
} as const;

export type CheckoutArtName = keyof typeof ART;

const { base } = colorTokens;

/**
 * The tile behind each drawing: existing 50-step tints, so the sampled category
 * tints of §19-E34 stay category-only.
 */
export const CHECKOUT_ART_TINT: Readonly<Record<CheckoutArtName, string>> = {
  bag: base.warning[50],
  card: base.primary[50],
  cash: base.success[50],
  clock: base.warning[50],
  mapPin: base.accent[50],
  scooter: base.warning[50],
  shop: base.accent[50],
};

interface CheckoutArtProps {
  name: CheckoutArtName;
  size: number;
}

export const CheckoutArt: React.FC<CheckoutArtProps> = React.memo(({ name, size }) => {
  const Art = ART[name];
  return (
    <Art
      width={size}
      height={size}
      testID={`checkout-art-${name}`}
      accessibilityElementsHidden
      importantForAccessibility='no-hide-descendants'
    />
  );
});

CheckoutArt.displayName = 'CheckoutArt';
