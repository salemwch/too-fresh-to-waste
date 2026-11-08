import { CreateOfferSchema } from '../../schemas/offer.schemas';
import {
  formatOfferWeight,
  isOfferWeight,
  OFFER_WEIGHT_KG,
  offerWeightKgOf,
} from '../offer-weight';

/**
 * The one rule for a merchant-stated weight per bag: what the backend DTO,
 * the zod schema and the web forms accept. The forms send what
 * `formatOfferWeight` writes, so every value it writes in range must be read
 * back by `offerWeightKgOf`.
 */
describe('offerWeightKgOf', () => {
  it.each([
    ['1.5 kg', 1.5],
    ['2 kg', 2],
    ['0.1 kg', OFFER_WEIGHT_KG.min],
    ['50 kg', OFFER_WEIGHT_KG.max],
    ['1.25 kg', 1.25],
    ['12.125 kg', 12.125],
  ])('%j is %d kg', (value, kg) => {
    expect(offerWeightKgOf(value)).toBe(kg);
  });

  it.each([
    ['below the minimum', '0.09 kg'],
    ['zero', '0 kg'],
    ['above the maximum', '50.001 kg'],
    ['three integer digits', '100 kg'],
    ['no unit', '1.5'],
    ['no space before the unit', '1.5kg'],
    ['grams', '500 g'],
    ['a comma', '1,5 kg'],
    ['four decimals', '1.2345 kg'],
    ['free text', 'environ 2 kg'],
    ['a negative', '-1 kg'],
    ['empty', ''],
    ['padded', ' 1.5 kg '],
  ])('refuses %s (%j)', (_case, value) => {
    expect(offerWeightKgOf(value)).toBeNull();
  });
});

describe('isOfferWeight', () => {
  it('accepts a weight and the empty string (a weight cleared)', () => {
    expect(isOfferWeight('1.5 kg')).toBe(true);
    expect(isOfferWeight('')).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isOfferWeight('heavy')).toBe(false);
    expect(isOfferWeight('80 kg')).toBe(false);
  });
});

describe('formatOfferWeight', () => {
  it.each([OFFER_WEIGHT_KG.min, 0.75, 1.5, 1.25, 12.125, OFFER_WEIGHT_KG.max])(
    '%d kg round-trips through the sent form',
    kg => {
      expect(offerWeightKgOf(formatOfferWeight(kg))).toBe(kg);
    },
  );
});

describe('CreateOfferSchema.estimatedWeight', () => {
  const field = CreateOfferSchema.shape.estimatedWeight;

  it.each(['1.5 kg', '', undefined])('accepts %j', value => {
    expect(field.safeParse(value).success).toBe(true);
  });

  it.each(['1.5', '80 kg', 'environ 2 kg'])('refuses %j', value => {
    expect(field.safeParse(value).success).toBe(false);
  });
});
