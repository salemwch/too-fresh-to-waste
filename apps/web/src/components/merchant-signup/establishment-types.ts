import type { FC } from 'react';
import {
  Apple,
  Building2,
  Coffee,
  Cookie,
  Fish,
  Flower2,
  GlassWater,
  Package,
  PawPrint,
  Scissors,
  ShoppingBag,
  Store,
  Utensils,
  UtensilsCrossed,
  Warehouse,
  Wheat,
  Zap,
} from 'lucide-react';
import { EstablishmentType } from '@foodwaste/shared';

/** Pre-select the most likely EstablishmentType from Google Place types */
export function guessTypeFromGoogleTypes(googleTypes?: string[]): EstablishmentType {
  if (!googleTypes?.length) return EstablishmentType.OTHER;
  const map: Record<string, EstablishmentType> = {
    restaurant: EstablishmentType.RESTAURANT,
    bakery: EstablishmentType.BAKERY,
    pastry_shop: EstablishmentType.PASTRY_SHOP,
    cafe: EstablishmentType.CAFE,
    coffee_shop: EstablishmentType.CAFE,
    meal_takeaway: EstablishmentType.TAKEAWAY,
    takeout_restaurant: EstablishmentType.TAKEAWAY,
    meal_delivery: EstablishmentType.FAST_FOOD,
    fast_food_restaurant: EstablishmentType.FAST_FOOD,
    sushi_restaurant: EstablishmentType.SUSHI_RESTAURANT,
    grocery_or_supermarket: EstablishmentType.SUPERMARKET,
    // GROCERY_STORE is no longer offered in the picker, so guessing it would
    // pre-select a value the form cannot render. Fall through to OTHER.
    grocery_store: EstablishmentType.OTHER,
    supermarket: EstablishmentType.SUPERMARKET,
    butcher_shop: EstablishmentType.BUTCHER_SHOP,
    liquor_store: EstablishmentType.BEVERAGE_SHOP,
    pet_store: EstablishmentType.PET_STORE,
    florist: EstablishmentType.FLOWER_PLANT,
    flower_shop: EstablishmentType.FLOWER_PLANT,
    lodging: EstablishmentType.HOTEL,
    hotel: EstablishmentType.HOTEL,
  };
  for (const t of googleTypes) {
    const mapped = map[t];
    if (mapped) return mapped;
  }
  return EstablishmentType.OTHER;
}

export const ESTABLISHMENT_TYPE_OPTIONS: {
  value: EstablishmentType;
  labelKey: string;
  Icon: FC<{ className?: string }>;
}[] = [
  { value: EstablishmentType.RESTAURANT, labelKey: 'typeRestaurant', Icon: Utensils },
  { value: EstablishmentType.BAKERY, labelKey: 'typeBakery', Icon: Wheat },
  { value: EstablishmentType.PASTRY_SHOP, labelKey: 'typePastryShop', Icon: Cookie },
  { value: EstablishmentType.CAFE, labelKey: 'typeCafe', Icon: Coffee },
  { value: EstablishmentType.FAST_FOOD, labelKey: 'typeFastFood', Icon: Zap },
  { value: EstablishmentType.BUFFET_RESTAURANT, labelKey: 'typeBuffet', Icon: UtensilsCrossed },
  { value: EstablishmentType.SUSHI_RESTAURANT, labelKey: 'typeSushi', Icon: Fish },
  { value: EstablishmentType.TAKEAWAY, labelKey: 'typeTakeaway', Icon: ShoppingBag },
  { value: EstablishmentType.SUPERMARKET, labelKey: 'typeSupermarket', Icon: Store },
  { value: EstablishmentType.WHOLESALER, labelKey: 'typeWholesaler', Icon: Warehouse },
  { value: EstablishmentType.FRUIT_VEGETABLES, labelKey: 'typeFruitVeg', Icon: Apple },
  { value: EstablishmentType.BUTCHER_SHOP, labelKey: 'typeButcher', Icon: Scissors },
  { value: EstablishmentType.BEVERAGE_SHOP, labelKey: 'typeBeverage', Icon: GlassWater },
  { value: EstablishmentType.PET_STORE, labelKey: 'typePetStore', Icon: PawPrint },
  { value: EstablishmentType.FLOWER_PLANT, labelKey: 'typeFlowerPlant', Icon: Flower2 },
  { value: EstablishmentType.HOTEL, labelKey: 'typeHotel', Icon: Building2 },
  { value: EstablishmentType.OTHER, labelKey: 'typeOther', Icon: Package },
];
