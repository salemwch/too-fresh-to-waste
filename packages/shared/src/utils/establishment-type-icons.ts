/**
 * The line icon of each shop type, drawn on the automatic offer cover
 * (DESIGN.md §13.18) when neither the offer nor its shop has a photo.
 *
 * Path data only, on a 24 x 24 viewBox, stroked (never filled): web draws them
 * in an `<svg>`, mobile in react-native-svg, from these same strings, so the
 * two cannot drift. The first six are the paths of the preview the owner
 * approved (look B, 2026-12-06).
 */

import { EstablishmentType } from '../enums/establishment.enum';

/** One drawing, shared by the types that look alike. */
type CoverIcon =
  | 'restaurant'
  | 'bakery'
  | 'pastry'
  | 'cafe'
  | 'hotel'
  | 'fruitVegetables'
  | 'groceries'
  | 'butcher'
  | 'beverage'
  | 'pet'
  | 'flower'
  | 'bag';

const COVER_ICON_PATHS: Readonly<Record<CoverIcon, readonly string[]>> = {
  // Fork and knife.
  restaurant: ['M6 3v6a2 2 0 0 0 4 0V3M8 3v18', 'M17 21V3c-2.5 1.5-3 5-3 8h3'],
  // A loaf with its scores.
  bakery: [
    'M4 13a8 5.5 0 0 1 16 0v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z',
    'M9 9.5 8 13M13 8.8 12 13M17 10l-1 3',
  ],
  // A cake with a candle.
  pastry: [
    'M4 20h16M5 20v-7h14v7',
    'M5 15.5c2.3 1 4.7-1 7 0s4.7 1 7 0',
    'M12 13V9',
    'M12 7.5c-1-1 0-2.5 0-3.5 0 1 1 2.5 0 3.5z',
  ],
  // A steaming cup.
  cafe: [
    'M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z',
    'M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16',
    'M8 3.5c-.8 1 .8 2 0 3M12 3.5c-.8 1 .8 2 0 3',
  ],
  // A serving cloche.
  hotel: ['M3 19h18', 'M5 19a7 7 0 0 1 14 0', 'M12 12V9.5M10.5 9.5h3'],
  // An apple.
  fruitVegetables: [
    'M12 7.5C9 5.5 4.5 7 5 12c.6 5 3.8 9 7 7.2 3.2 1.8 6.4-2.2 7-7.2.5-5-4-6.5-7-4.5z',
    'M12 7.5c0-2 1-3.5 3-4',
  ],
  // A shopping cart.
  groceries: [
    'M3 4h2l2.2 10.2a1 1 0 0 0 1 .8h8.6a1 1 0 0 0 1-.8L19.5 8H6.1',
    'M10 19.5a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0z',
    'M18 19.5a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0z',
  ],
  // A drumstick.
  butcher: [
    'M10.5 13.5c-1.4-2.6-.6-6.2 2-8a5.5 5.5 0 0 1 6.5 8.6c-1.8 1.8-4.8 2.3-7 .9',
    'M11 14l-3.2 3.2',
    'M7.8 17.2a1.6 1.6 0 1 0-2.3 2.3 1.6 1.6 0 1 0 2.3-2.3z',
  ],
  // A bottle with its label.
  beverage: [
    'M10 3h4',
    'M10.5 3v3.5l-2 3A2 2 0 0 0 8 11v8.5A1.5 1.5 0 0 0 9.5 21h5a1.5 1.5 0 0 0 1.5-1.5V11a2 2 0 0 0-.5-1.5l-2-3V3',
    'M8 13h8',
  ],
  // A paw print.
  pet: [
    'M12 13c-2.5 0-4.5 2.6-4.5 4.5 0 1.4 1 2.5 2.3 2.5.9 0 1.4-.5 2.2-.5s1.3.5 2.2.5c1.3 0 2.3-1.1 2.3-2.5 0-1.9-2-4.5-4.5-4.5z',
    'M7 7.5a1.5 2 0 1 0 0 4 1.5 2 0 1 0 0-4z',
    'M10.5 4a1.5 2 0 1 0 0 4 1.5 2 0 1 0 0-4z',
    'M13.5 4a1.5 2 0 1 0 0 4 1.5 2 0 1 0 0-4z',
    'M17 7.5a1.5 2 0 1 0 0 4 1.5 2 0 1 0 0-4z',
  ],
  // A flower on its stem.
  flower: [
    'M12 21v-8',
    'M12 17c-2.5 0-4-1.5-4.5-3.5 2.2 0 4 1.3 4.5 3.5z',
    'M14 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
    'M12 6a2.5 2.5 0 1 1 3.5 2 2.5 2.5 0 1 1-1.5 3.5 2.5 2.5 0 1 1-4 0A2.5 2.5 0 1 1 8.5 8 2.5 2.5 0 1 1 12 6z',
  ],
  // A shopping bag: the app's own mark for "a bag of food".
  bag: ['M5 8h14l-1 12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1z', 'M9 8V6.5a3 3 0 0 1 6 0V8'],
};

/**
 * Every shop type's drawing. A `Record` over the enum, so a type added there
 * fails to compile here until it is drawn (and `offer-visual.spec.ts` checks
 * the same at run time).
 */
const ICON_OF_TYPE: Readonly<Record<EstablishmentType, CoverIcon>> = {
  [EstablishmentType.RESTAURANT]: 'restaurant',
  [EstablishmentType.BUFFET_RESTAURANT]: 'restaurant',
  [EstablishmentType.SUSHI_RESTAURANT]: 'restaurant',
  [EstablishmentType.TAKEAWAY]: 'restaurant',
  [EstablishmentType.FAST_FOOD]: 'restaurant',
  [EstablishmentType.BAKERY]: 'bakery',
  [EstablishmentType.PASTRY_SHOP]: 'pastry',
  [EstablishmentType.CAFE]: 'cafe',
  [EstablishmentType.HOTEL]: 'hotel',
  [EstablishmentType.FRUIT_VEGETABLES]: 'fruitVegetables',
  [EstablishmentType.GROCERY_STORE]: 'groceries',
  [EstablishmentType.SUPERMARKET]: 'groceries',
  [EstablishmentType.WHOLESALER]: 'groceries',
  [EstablishmentType.BUTCHER_SHOP]: 'butcher',
  [EstablishmentType.BEVERAGE_SHOP]: 'beverage',
  [EstablishmentType.PET_STORE]: 'pet',
  [EstablishmentType.FLOWER_PLANT]: 'flower',
  [EstablishmentType.OTHER]: 'bag',
};

/** The path data (viewBox 0 0 24 24, stroke only) of a shop type's cover icon. */
export function establishmentTypeIcon(type: EstablishmentType): readonly string[] {
  return COVER_ICON_PATHS[ICON_OF_TYPE[type]];
}
