import { EstablishmentType } from '@foodwaste/shared';

/** One pictograph per shop type, shown where the copy has `{emoji}`. Code-only. */
export const ESTABLISHMENT_EMOJI: Readonly<Record<EstablishmentType, string>> = Object.freeze({
  [EstablishmentType.RESTAURANT]: '\u{1F37D}️',
  [EstablishmentType.BAKERY]: '\u{1F950}',
  [EstablishmentType.PASTRY_SHOP]: '\u{1F370}',
  [EstablishmentType.CAFE]: '☕',
  [EstablishmentType.FAST_FOOD]: '\u{1F354}',
  [EstablishmentType.BUFFET_RESTAURANT]: '\u{1F372}',
  [EstablishmentType.SUSHI_RESTAURANT]: '\u{1F363}',
  [EstablishmentType.TAKEAWAY]: '\u{1F961}',
  [EstablishmentType.GROCERY_STORE]: '\u{1F6D2}',
  [EstablishmentType.SUPERMARKET]: '\u{1F6D2}',
  [EstablishmentType.FRUIT_VEGETABLES]: '\u{1F955}',
  [EstablishmentType.BUTCHER_SHOP]: '\u{1F969}',
  [EstablishmentType.BEVERAGE_SHOP]: '\u{1F9C3}',
  [EstablishmentType.PET_STORE]: '\u{1F43E}',
  [EstablishmentType.FLOWER_PLANT]: '\u{1F490}',
  [EstablishmentType.HOTEL]: '\u{1F3E8}',
  [EstablishmentType.WHOLESALER]: '\u{1F4E6}',
  [EstablishmentType.OTHER]: '\u{1F6CD}️',
});

const isEstablishmentType = (value: unknown): value is EstablishmentType =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(ESTABLISHMENT_EMOJI, value);

export function establishmentEmojiOf(type: unknown): string {
  return ESTABLISHMENT_EMOJI[isEstablishmentType(type) ? type : EstablishmentType.OTHER];
}
