/**
 * Filter Options Constants
 *
 * Predefined filter options for the search experience
 */

import { OfferType } from '@/features/offers/types/offer.types';

/**
 * `ESTABLISHMENT_TYPE_OPTIONS` used to live here: eight `{ value, label, icon }`
 * entries with emoji markers and hardcoded English labels.
 *
 * It was removed rather than translated, for two reasons:
 *
 *  1. **It was incomplete.** It listed 8 of the 17 `EstablishmentType` values,
 *     so a merchant registered as a pastry shop, buffet, sushi restaurant,
 *     takeaway, fruit & veg stall, butcher, drinks shop, pet store or florist
 *     could not be filtered for anywhere in the app.
 *  2. **It was a second source of truth.** The home rail, this filter sheet and
 *     the active chips each needed labels and icons for the same concept, and
 *     nothing kept them in step.
 *
 * Both are now answered by `features/offers/constants/establishmentCategories`,
 * which maps all 17 types onto 9 categories, carries i18n label keys instead of
 * English strings, and ships one duotone SVG per category in place of the
 * emoji. Import from there.
 */

// ============================================================================
// Cuisine Types with Flag Icons
// ============================================================================

interface CuisineTypeOption {
  value: string;
  /**
   * i18n key, translated where the option is rendered. Never an English
   * string: these lists are module-scope, so the language is not known yet.
   */
  labelKey: string;
  flag: string;
}

export const CUISINE_TYPE_OPTIONS: readonly CuisineTypeOption[] = [
  { value: 'tunisian', labelKey: 'search.cuisines.tunisian', flag: '🇹🇳' },
  { value: 'italian', labelKey: 'search.cuisines.italian', flag: '🇮🇹' },
  { value: 'asian', labelKey: 'search.cuisines.asian', flag: '🇨🇳' },
  { value: 'french', labelKey: 'search.cuisines.french', flag: '🇫🇷' },
  { value: 'shami', labelKey: 'search.cuisines.shami', flag: '🌙' },
  { value: 'vegetarian', labelKey: 'search.cuisines.vegetarian', flag: '🥗' },
  { value: 'mediterranean', labelKey: 'search.cuisines.mediterranean', flag: '🌊' },
];

// ============================================================================
// Food Categories
// ============================================================================

interface CategoryOption {
  value: string;
  /**
   * i18n key, translated where the option is rendered. Never an English
   * string: these lists are module-scope, so the language is not known yet.
   */
  labelKey: string;
  icon?: string;
}

export const CATEGORY_OPTIONS: readonly CategoryOption[] = [
  { value: 'pizza', labelKey: 'search.foodCategories.pizza', icon: '🍕' },
  { value: 'bakery', labelKey: 'search.foodCategories.bakery', icon: '🥐' },
  { value: 'pasta', labelKey: 'search.foodCategories.pasta', icon: '🍝' },
  { value: 'dessert', labelKey: 'search.foodCategories.dessert', icon: '🍰' },
  { value: 'breakfast', labelKey: 'search.foodCategories.breakfast', icon: '🥞' },
  { value: 'lunch', labelKey: 'search.foodCategories.lunch', icon: '🍱' },
  { value: 'dinner', labelKey: 'search.foodCategories.dinner', icon: '🍛' },
  { value: 'sandwich', labelKey: 'search.foodCategories.sandwich', icon: '🥪' },
  { value: 'salad', labelKey: 'search.foodCategories.salad', icon: '🥗' },
  { value: 'soup', labelKey: 'search.foodCategories.soup', icon: '🍲' },
  { value: 'sushi', labelKey: 'search.foodCategories.sushi', icon: '🍣' },
  { value: 'burger', labelKey: 'search.foodCategories.burger', icon: '🍔' },
];

// ============================================================================
// Offer Types with Icons
// ============================================================================

interface OfferTypeOption {
  value: OfferType | null;
  /**
   * i18n key, translated where the option is rendered. Never an English
   * string: these lists are module-scope, so the language is not known yet.
   */
  labelKey: string;
  icon: string;
}

export const OFFER_TYPE_OPTIONS: readonly OfferTypeOption[] = [
  { value: null, labelKey: 'search.allTypes', icon: '🎁' },
  { value: OfferType.SURPRISE_BAG, labelKey: 'offers.types.surprise_bag', icon: '🎁' },
  { value: OfferType.SPECIFIC_ITEMS, labelKey: 'offers.types.specific_items', icon: '📦' },
  { value: OfferType.MEAL_DEAL, labelKey: 'offers.types.meal_deal', icon: '🍱' },
];
