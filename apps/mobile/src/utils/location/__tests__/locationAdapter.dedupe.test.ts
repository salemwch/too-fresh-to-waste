import { LocationAdapter } from '../locationAdapter';

import type { ILocationResult } from '@/types/location.types';

/**
 * Merging the location picker's local towns with Google suggestions.
 *
 * Google autocomplete results arrive with placeholder coords (0, 0) and an
 * empty Arabic name until one is chosen. Before 2026-10-18 both made them look
 * like duplicates of each other, so only the first ever showed. That was
 * invisible while the app read the autocomplete envelope wrongly and got no
 * suggestions at all.
 */

const google = (id: string, name: string): ILocationResult => ({
  id: `GOOGLE_${id}`,
  name,
  nameAr: '',
  subtext: 'Tunisie',
  coords: { lat: 0, lng: 0 },
  source: 'GOOGLE',
  googlePlaceId: id,
});

const local = (id: string, name: string, nameAr: string, lat: number, lng: number) =>
  ({
    id: `LOCAL_${id}`,
    name,
    nameAr,
    subtext: 'Sousse',
    coords: { lat, lng },
    source: 'LOCAL',
  }) as ILocationResult;

describe('LocationAdapter.removeDuplicates', () => {
  it('keeps every distinct Google suggestion, despite their placeholder coords', () => {
    const suggestions = [
      google('a', 'Msaken'),
      google('b', 'Msaken Regional Hospital'),
      google('c', 'Msaken sousse'),
    ];

    expect(LocationAdapter.removeDuplicates(suggestions).map(r => r.name)).toEqual([
      'Msaken',
      'Msaken Regional Hospital',
      'Msaken sousse',
    ]);
  });

  it('drops a Google suggestion naming a town already found locally, spelled differently', () => {
    const merged = LocationAdapter.removeDuplicates([
      google('a', "M'saken"),
      local('msaken', 'Msaken', 'مساكن', 35.73, 10.58),
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0]!.source).toBe('LOCAL');
  });

  it.each([
    ['Café Sahloul', 'Cafe Sahloul'],
    ['أحمد', 'احمد'],
  ])('treats %p and %p as one place (shared search folding)', (a, b) => {
    const merged = LocationAdapter.removeDuplicates([google('a', a), google('b', b)]);
    expect(merged).toHaveLength(1);
  });

  it('keeps two Google suggestions with one name in different towns', () => {
    const sfax = { ...google('a', 'Avenue Habib Bourguiba'), subtext: 'Sfax, Tunisie' };
    const tunis = { ...google('b', 'Avenue Habib Bourguiba'), subtext: 'Tunis, Tunisie' };

    expect(LocationAdapter.removeDuplicates([sfax, tunis])).toHaveLength(2);
  });

  it('still drops two real places less than 100 m apart', () => {
    const merged = LocationAdapter.removeDuplicates([
      local('a', 'Sahloul 1', 'سهلول 1', 35.83, 10.59),
      local('b', 'Sahloul centre', 'سهلول المركز', 35.8301, 10.5901),
    ]);

    expect(merged).toHaveLength(1);
  });

  it('keeps two real places far apart with different names', () => {
    const merged = LocationAdapter.removeDuplicates([
      local('a', 'Msaken', 'مساكن', 35.73, 10.58),
      local('b', 'Sousse', 'سوسة', 35.83, 10.64),
    ]);

    expect(merged).toHaveLength(2);
  });
});
