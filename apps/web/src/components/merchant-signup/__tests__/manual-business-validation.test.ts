/**
 * The find step's check of a business typed by hand: every refused field is
 * named at once, so the merchant fixes them in one pass.
 */
import { EstablishmentType } from '@foodwaste/shared';

import type { ManualBusiness } from '../manual-business';
import { invalidManualFields } from '../manual-business-validation';

const TUNIS = { lat: 36.8065, lng: 10.1815 };
const VALID: ManualBusiness = {
  name: 'Boulangerie',
  street: '12 rue de Rome',
  city: 'Tunis',
  pin: TUNIS,
};

const sorted = (fields: string[]) => [...fields].sort();

describe('invalidManualFields', () => {
  it('a complete business inside Tunisia has no invalid field', () => {
    expect(invalidManualFields(VALID, null)).toEqual([]);
  });

  it('no pin yet: the pin and every other refused field are named together', () => {
    // A missing pin used to send NaN, which stops the schema before its
    // manual rules run: only the pin was named, and the city came later.
    expect(
      sorted(invalidManualFields({ ...VALID, pin: null, city: 'T', street: '' }, null)),
    ).toEqual(['city', 'pin', 'street']);
  });

  it('no pin and nothing else wrong: only the pin', () => {
    expect(invalidManualFields({ ...VALID, pin: null }, null)).toEqual(['pin']);
  });

  it('no pin, a one-letter name and a blank city', () => {
    expect(
      sorted(invalidManualFields({ name: 'B', street: 'x', city: '  ', pin: null }, null)),
    ).toEqual(['city', 'name', 'pin']);
  });

  it('a pin outside Tunisia is named with the other fields', () => {
    expect(
      sorted(invalidManualFields({ ...VALID, city: '', pin: { lat: 48.85, lng: 2.35 } }, null)),
    ).toEqual(['city', 'pin']);
  });

  it('the type is skipped while it is not chosen, and checked once it is', () => {
    expect(invalidManualFields(VALID, null)).toEqual([]);
    expect(invalidManualFields(VALID, EstablishmentType.BAKERY)).toEqual([]);
  });
});
