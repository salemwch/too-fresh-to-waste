import { EstablishmentType } from '../../enums';
import { BusinessInfoSchema } from '../auth.schemas';

/**
 * The distinct issue paths a parse reports, joined ('addressComponents.city').
 * A city over 100 characters is refused by both the field's own maximum and
 * the manual-business rule: one path.
 */
const issuePaths = (input: unknown): string[] => {
  const result = BusinessInfoSchema.safeParse(input);
  return result.success ? [] : [...new Set(result.error.issues.map(issue => issue.path.join('.')))];
};

const placesBusiness = {
  name: 'Boulangerie Lac',
  googlePlaceId: 'ChIJ-tunis-lac',
  latitude: 36.84,
  longitude: 10.23,
  formattedAddress: '1 Rue du Lac, Tunis',
};

const manualBusiness = {
  locationSource: 'manual' as const,
  name: 'Chez Amel',
  latitude: 36.84,
  longitude: 10.23,
  formattedAddress: '12 Rue de Marseille',
  addressComponents: { city: 'Tunis' },
  establishmentType: EstablishmentType.BAKERY,
};

describe('BusinessInfoSchema (mirrors the backend BusinessInfoDto)', () => {
  it('a Google Places business without locationSource is accepted, as before the field', () => {
    expect(issuePaths(placesBusiness)).toEqual([]);
  });

  it('google_places named explicitly is accepted', () => {
    expect(issuePaths({ ...placesBusiness, locationSource: 'google_places' })).toEqual([]);
  });

  it.each([
    ['no locationSource', {}],
    ['google_places', { locationSource: 'google_places' }],
  ])('%s without a place id: googlePlaceId is required', (_label, extra) => {
    const { googlePlaceId: _omitted, ...rest } = placesBusiness;
    expect(issuePaths({ ...rest, ...extra })).toEqual(['googlePlaceId']);
  });

  it('a manual business with type, street line, city and a pin in Tunisia is accepted', () => {
    expect(issuePaths(manualBusiness)).toEqual([]);
  });

  it('a manual business pinned on the box edge is accepted', () => {
    expect(issuePaths({ ...manualBusiness, latitude: 37.6, longitude: 7.5 })).toEqual([]);
  });

  it.each([
    ['a place id', { googlePlaceId: 'ChIJ-x' }, ['googlePlaceId']],
    ['Google types', { types: ['bakery'] }, ['types']],
    ['no type', { establishmentType: undefined }, ['establishmentType']],
    ['no address components', { addressComponents: undefined }, ['addressComponents.city']],
    ['a one-letter city', { addressComponents: { city: ' T ' } }, ['addressComponents.city']],
    [
      'a 101-character city',
      { addressComponents: { city: 'a'.repeat(101) } },
      ['addressComponents.city'],
    ],
    ['a pin in Algiers', { latitude: 36.75, longitude: 3.06 }, ['latitude']],
    ['an empty street line', { formattedAddress: '' }, ['formattedAddress']],
  ])('a manual business with %s is refused', (_label, change, paths) => {
    expect(issuePaths({ ...manualBusiness, ...change })).toEqual(paths);
  });

  it('a 100-character city is accepted', () => {
    expect(issuePaths({ ...manualBusiness, addressComponents: { city: 'a'.repeat(100) } })).toEqual(
      [],
    );
  });

  // AddressComponentsDto.city trims before its bounds (merchant-signup
  // integration spec stores `  ${'S'.repeat(100)}  ` as 100 letters).
  it('a 100-letter city with surrounding spaces is accepted, and sent trimmed', () => {
    const city = `  ${'a'.repeat(100)}  `;
    const result = BusinessInfoSchema.safeParse({ ...manualBusiness, addressComponents: { city } });
    expect(result.success && result.data.addressComponents?.city).toBe('a'.repeat(100));
  });

  it('a 101-letter city is refused however it is padded', () => {
    expect(
      issuePaths({ ...manualBusiness, addressComponents: { city: ` ${'a'.repeat(101)} ` } }),
    ).toEqual(['addressComponents.city']);
  });

  it('a Places business with a padded 100-letter city is accepted', () => {
    expect(
      issuePaths({ ...placesBusiness, addressComponents: { city: `  ${'a'.repeat(100)}  ` } }),
    ).toEqual([]);
  });

  it('an unknown locationSource is refused', () => {
    expect(issuePaths({ ...placesBusiness, locationSource: 'osm' })).toEqual(['locationSource']);
  });
});
