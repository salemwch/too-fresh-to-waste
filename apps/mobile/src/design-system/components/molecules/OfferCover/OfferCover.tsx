/**
 * OfferCover - the automatic cover an offer shows where its photo would be
 * when neither the offer nor its shop has one (DESIGN.md §13.18, look "B -
 * Cream and ink", owner 2026-12-06).
 *
 * Drawn at render from the shop's type and name: no image file, nothing
 * stored. Which of photo, shop photo or cover a card shows is decided by
 * `offerVisual` in @foodwaste/shared, never here.
 */

import { EstablishmentType, establishmentTypeIcon } from '@foodwaste/shared';
import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { isAppRTL } from '@/i18n/direction';

import { colorTokens } from '../../../tokens/colors';
import { spacingTokens } from '../../../tokens/spacing';
import { Text } from '../../atoms/Text';

/**
 * Every shop type's label key, written out so the key checks see each one
 * (`usedKeys`, `localeParity`). A `Record` over the enum: a type added there
 * fails to compile here until it is named in en, fr and ar.
 */
export const ESTABLISHMENT_TYPE_LABEL_KEY: Readonly<Record<EstablishmentType, string>> = {
  [EstablishmentType.RESTAURANT]: 'establishmentTypes.restaurant',
  [EstablishmentType.BAKERY]: 'establishmentTypes.bakery',
  [EstablishmentType.PASTRY_SHOP]: 'establishmentTypes.pastry_shop',
  [EstablishmentType.CAFE]: 'establishmentTypes.cafe',
  [EstablishmentType.FAST_FOOD]: 'establishmentTypes.fast_food',
  [EstablishmentType.BUFFET_RESTAURANT]: 'establishmentTypes.buffet_restaurant',
  [EstablishmentType.SUSHI_RESTAURANT]: 'establishmentTypes.sushi_restaurant',
  [EstablishmentType.TAKEAWAY]: 'establishmentTypes.takeaway',
  [EstablishmentType.GROCERY_STORE]: 'establishmentTypes.grocery_store',
  [EstablishmentType.SUPERMARKET]: 'establishmentTypes.supermarket',
  [EstablishmentType.FRUIT_VEGETABLES]: 'establishmentTypes.fruit_vegetables',
  [EstablishmentType.BUTCHER_SHOP]: 'establishmentTypes.butcher_shop',
  [EstablishmentType.BEVERAGE_SHOP]: 'establishmentTypes.beverage_shop',
  [EstablishmentType.PET_STORE]: 'establishmentTypes.pet_store',
  [EstablishmentType.FLOWER_PLANT]: 'establishmentTypes.flower_plant',
  [EstablishmentType.HOTEL]: 'establishmentTypes.hotel',
  [EstablishmentType.WHOLESALER]: 'establishmentTypes.wholesaler',
  [EstablishmentType.OTHER]: 'establishmentTypes.other',
};

/** The icon on a full cover; a compact one draws it at half its box. */
const FULL_ICON_SIZE = 32;
const ICON_STROKE_WIDTH = 1.8;
const INK = colorTokens.base.brandGreen[500];
const NAME_INK = colorTokens.base.primary[500];

export interface OfferCoverProps {
  type: EstablishmentType;
  /** The shop name: drawn on a full cover, and the cover's accessible name. */
  name: string;
  /**
   * `full` (a box 120px wide and up): icon, name and type. `compact` (a
   * thumbnail): the icon only.
   * @default 'full'
   */
  size?: 'full' | 'compact';
  /**
   * Hidden from screen readers, as the photo it replaces is, where the box sits
   * inside a control that is already labelled (the offer card).
   * @default false
   */
  decorative?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const OfferCoverComponent: React.FC<OfferCoverProps> = ({
  type,
  name,
  size = 'full',
  decorative = false,
  style,
  testID = 'offer-cover',
}) => {
  const { t } = useTranslation();
  const typeLabel = t(ESTABLISHMENT_TYPE_LABEL_KEY[type]);
  const full = size === 'full';
  const iconSize = full ? FULL_ICON_SIZE : '50%';

  return (
    // A picture does nothing when activated, so there is no hint to give.
    // eslint-disable-next-line react-native-a11y/has-accessibility-hint
    <View
      style={[styles.ground, style]}
      testID={testID}
      accessible={!decorative}
      accessibilityRole={decorative ? undefined : 'image'}
      accessibilityLabel={decorative ? undefined : name.length > 0 ? name : typeLabel}
      accessibilityElementsHidden={decorative}
      importantForAccessibility={decorative ? 'no-hide-descendants' : 'yes'}
    >
      <Svg
        width={iconSize}
        height={iconSize}
        viewBox='0 0 24 24'
        fill='none'
        testID={`${testID}-icon`}
      >
        {establishmentTypeIcon(type).map(d => (
          <Path
            key={d}
            d={d}
            stroke={INK}
            strokeWidth={ICON_STROKE_WIDTH}
            strokeLinecap='round'
            strokeLinejoin='round'
            fill='none'
          />
        ))}
      </Svg>
      {full && name.length > 0 && (
        <Text
          variant='coverName'
          color={NAME_INK}
          align='center'
          numberOfLines={2}
          testID={`${testID}-name`}
        >
          {name}
        </Text>
      )}
      {full && (
        <Text
          // Caveat has no Arabic letters: Arabic sets the type in the body face.
          variant={isAppRTL() ? 'coverTypeBody' : 'coverTypeHand'}
          color={INK}
          align='center'
          numberOfLines={1}
          testID={`${testID}-type`}
        >
          {typeLabel}
        </Text>
      )}
    </View>
  );
};

OfferCoverComponent.displayName = 'OfferCover';

export const OfferCover = memo(OfferCoverComponent);

const styles = StyleSheet.create({
  // Centred, so nothing in it mirrors under RTL.
  ground: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacingTokens.base.xs,
    padding: spacingTokens.base.sm,
    backgroundColor: colorTokens.base.cream[500],
  },
});
