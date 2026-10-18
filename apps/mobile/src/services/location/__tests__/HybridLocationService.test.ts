import { hybridLocationService } from '../HybridLocationService';
import { localLocationService } from '../LocalLocationService';
import { remoteLocationService } from '../RemoteLocationService';

import type { ILocationResult } from '@/types/location.types';

/**
 * The location picker's search: local towns first, Google only when they are
 * not enough. Each Google request costs money, so the cases that must NOT
 * reach Google are the ones pinned here (2026-10-18).
 */

jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

let autocomplete: jest.SpiedFunction<typeof remoteLocationService.autocomplete>;

const google = (name: string): ILocationResult => ({
  id: `GOOGLE_${name}`,
  name,
  nameAr: '',
  subtext: 'Tunisie',
  coords: { lat: 0, lng: 0 },
  source: 'GOOGLE',
  googlePlaceId: name,
});

beforeAll(async () => {
  await localLocationService.initialize();
});

beforeEach(() => {
  autocomplete = jest.spyOn(remoteLocationService, 'autocomplete').mockResolvedValue([]);
});

describe('HybridLocationService.search', () => {
  it.each(["''", '..', "M'", 'َُ'])(
    'sends %p nowhere: nothing searchable once folded',
    async query => {
      await expect(hybridLocationService.search(query)).resolves.toEqual([]);
      expect(autocomplete).not.toHaveBeenCalled();
    },
  );

  it.each(["m'saken", 'MSAKEN', 'مَسَاكِن'])(
    'finds %p locally and skips Google: a forgiving exact match counts',
    async query => {
      const results = await hybridLocationService.search(query, { minLocalResults: 1 });

      expect(results.some(r => r.name.startsWith('MSAKEN'))).toBe(true);
      expect(autocomplete).not.toHaveBeenCalled();
    },
  );

  it('asks Google, without a session token, when nothing local matches', async () => {
    autocomplete.mockResolvedValue([google('Hammamet Sud'), google('Hammamet Nord')]);

    const results = await hybridLocationService.search('zzqxw hammamet sud');

    expect(autocomplete).toHaveBeenCalledWith('zzqxw hammamet sud', undefined, expect.any(Number));
    // Both Google suggestions survive the merge (placeholder coords are not "0 m apart").
    expect(results.map(r => r.name)).toEqual(['Hammamet Sud', 'Hammamet Nord']);
  });
});
