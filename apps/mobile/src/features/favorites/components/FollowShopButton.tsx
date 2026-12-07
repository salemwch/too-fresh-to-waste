/**
 * "Follow shop" / "Following": the shop's favourite (owner decision
 * 2026-12-07). On the map's shop sheet and on the offer screen beside the
 * heart. Following a shop is what brings its "Price reduced" notice.
 *
 * The design system's Button (DESIGN.md §13.1), `tertiary` (a surface with an
 * outline, so it reads on the offer photo as on the sheet), `md`, its leading
 * icon 16 (§5.2 `sm`): a storefront outline, filled in primary once followed,
 * as the heart fills. No spinner: it flips at once and saves in the background
 * (performance.md "Answer at once"); while the save runs it is disabled, so a
 * second tap cannot race a rollback.
 *
 * A screen reader hears the shop's name with the state ("Follow Boulangerie",
 * "Following Boulangerie") and `selected` once followed; the hint says what a
 * tap does (start or stop the shop's notices).
 */

import React, { memo, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { type Pressable, type StyleProp, type ViewStyle } from 'react-native';

import { Button, Icon } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { useFollowShop } from '../hooks/useFollowShop';

const { sizing, touchTarget } = spacingTokens;

/** The button is 40 tall (§5.1 `md`); the hit area reaches the 44 minimum (§11.4). */
const HIT_OUT = (touchTarget.minimum - sizing.button.md) / 2;
const HIT_SLOP = Object.freeze({ top: HIT_OUT, bottom: HIT_OUT, left: 0, right: 0 });

interface FollowShopButtonProps {
  readonly shopId: string;
  readonly shopName?: string | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}

function FollowShopButtonView({
  shopId,
  shopName,
  style,
  testID = 'follow-shop',
}: FollowShopButtonProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  // Where the consent sheet sends a screen reader's focus back on close.
  const buttonRef = useRef<React.ComponentRef<typeof Pressable>>(null);
  const { isFollowing, toggle, isLoading } = useFollowShop(shopId, shopName, undefined, buttonRef);

  const handlePress = useCallback(() => {
    void toggle();
  }, [toggle]);

  const label = isFollowing
    ? t('favorites.followShop.following')
    : t('favorites.followShop.follow');
  const name = shopName?.trim();
  const accessibilityLabel =
    name !== undefined && name.length > 0
      ? t(isFollowing ? 'favorites.followShop.a11yFollowing' : 'favorites.followShop.a11yFollow', {
          name,
        })
      : label;

  return (
    <Button
      ref={buttonRef}
      variant='tertiary'
      size='md'
      style={style}
      leftIcon={
        <Icon
          name={isFollowing ? 'storefront' : 'storefront-outline'}
          family='Ionicons'
          size={sizing.icon.sm}
          color={isFollowing ? theme.colors.primary : theme.colors.onSurface}
        />
      }
      onPress={handlePress}
      disabled={isLoading}
      hitSlop={HIT_SLOP}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={
        isFollowing
          ? t('favorites.followShop.a11yHintUnfollow')
          : t('favorites.followShop.a11yHintFollow')
      }
      accessibilityState={{ selected: isFollowing, disabled: isLoading }}
      testID={testID}
    >
      {label}
    </Button>
  );
}

export const FollowShopButton = memo(FollowShopButtonView);
