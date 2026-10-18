import axios from 'axios';

import { remoteLocationService } from '../RemoteLocationService';

/**
 * Every response from the backend arrives inside its envelope
 * (`{ status, data, ... }`, the global TransformInterceptor). This service used
 * to read `response.data` as the payload itself, found an object where it
 * expected an array, and returned [] for every search: typing "msa" on the
 * Search tab said "no results" while Google had answered with Msaken.
 *
 * The fixtures below are the shapes production actually returned on
 * 2026-10-18 (GET /geolocation/location/autocomplete?query=msa), trimmed to
 * two suggestions. Note there is no `message` field.
 */

jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn(), logError: jest.fn() },
}));

const SESSION = '11111111-2222-4333-8444-555555555555';

const MSAKEN_SUGGESTIONS = [
  {
    id: 'GOOGLE_ChIJlb8Uqrf1_RIRGsbezElcOlM',
    name: 'Msaken',
    nameAr: 'Msaken',
    subtext: 'Tunisie',
    source: 'GOOGLE',
    googlePlaceId: 'ChIJlb8Uqrf1_RIRGsbezElcOlM',
    types: ['geocode', 'political', 'locality'],
  },
  {
    id: 'GOOGLE_ChIJTxXnGwD1_RIRK5Md1_3ZsFA',
    name: 'Msaken sousse',
    nameAr: 'Msaken sousse',
    subtext: "M'saken, Tunisie",
    source: 'GOOGLE',
    googlePlaceId: 'ChIJTxXnGwD1_RIRK5Md1_3ZsFA',
    types: ['establishment', 'point_of_interest', 'service'],
  },
];

const envelope = (data: unknown) => ({ data: { status: 200, data } });

// A spy rather than jest.mock('axios'): the service's module graph builds the
// shared apiClient instance at import time, which needs the real axios.create.
// Created per test because the config restores mocks between tests, which would
// silently put the real axios.get back and send these requests to the network.
let mockGet: jest.SpiedFunction<typeof axios.get>;

beforeEach(() => {
  mockGet = jest.spyOn(axios, 'get');
});

describe('RemoteLocationService.autocomplete', () => {
  it('returns the suggestions inside the envelope, as production sends them', async () => {
    mockGet.mockResolvedValue(envelope(MSAKEN_SUGGESTIONS));

    const results = await remoteLocationService.autocomplete('msa', SESSION, 5);

    expect(results.map(r => r.name)).toEqual(['Msaken', 'Msaken sousse']);
    expect(results[0]).toEqual({
      id: 'GOOGLE_ChIJlb8Uqrf1_RIRGsbezElcOlM',
      name: 'Msaken',
      nameAr: 'Msaken',
      subtext: 'Tunisie',
      coords: { lat: 0, lng: 0 },
      source: 'GOOGLE',
      googlePlaceId: 'ChIJlb8Uqrf1_RIRGsbezElcOlM',
    });
  });

  it('sends the trimmed query, the session token and the limit', async () => {
    mockGet.mockResolvedValue(envelope([]));

    await remoteLocationService.autocomplete('  msa  ', SESSION, 3);

    expect(mockGet).toHaveBeenCalledTimes(1);
    const [url, config] = mockGet.mock.calls[0]!;
    expect(url).toMatch(/\/geolocation\/location\/autocomplete$/);
    expect(config?.params).toEqual({ query: 'msa', sessionToken: SESSION, limit: 3 });
  });

  it('returns [] when Google found nothing', async () => {
    mockGet.mockResolvedValue(envelope([]));

    await expect(remoteLocationService.autocomplete('zzzz', SESSION)).resolves.toEqual([]);
  });

  it.each([
    ['a bare array, with no envelope', MSAKEN_SUGGESTIONS],
    ['an envelope without a status', { data: MSAKEN_SUGGESTIONS }],
    ['an envelope whose data is not a list', { status: 200, data: { name: 'Msaken' } }],
    ['an empty body', ''],
  ])('returns [] instead of throwing for %s', async (_label, body) => {
    mockGet.mockResolvedValue({ data: body });

    await expect(remoteLocationService.autocomplete('msa', SESSION)).resolves.toEqual([]);
  });

  it('returns [] when the request fails', async () => {
    mockGet.mockRejectedValue(Object.assign(new Error('Network Error'), { isAxiosError: true }));

    await expect(remoteLocationService.autocomplete('msa', SESSION)).resolves.toEqual([]);
  });

  it.each(['', 'm', ' m '])('makes no request for the query %p (under 2 characters)', async q => {
    await expect(remoteLocationService.autocomplete(q, SESSION)).resolves.toEqual([]);
    expect(mockGet).not.toHaveBeenCalled();
  });
});

describe('RemoteLocationService.getPlaceDetails', () => {
  const MSAKEN_DETAILS = {
    id: 'GOOGLE_ChIJlb8Uqrf1_RIRGsbezElcOlM',
    name: 'Msaken',
    nameAr: 'Msaken',
    subtext: 'Tunisie',
    coords: { lat: 35.7292, lng: 10.5806 },
    source: 'GOOGLE',
    formattedAddress: 'Msaken, Tunisie',
    googlePlaceId: 'ChIJlb8Uqrf1_RIRGsbezElcOlM',
  };

  it('returns the place inside the envelope, with its real coordinates', async () => {
    mockGet.mockResolvedValue(envelope(MSAKEN_DETAILS));

    const place = await remoteLocationService.getPlaceDetails(
      'ChIJlb8Uqrf1_RIRGsbezElcOlM',
      SESSION,
    );

    // Before the fix this was the envelope itself: no name, no coords, so
    // choosing a suggestion could never move the map.
    expect(place).toEqual(MSAKEN_DETAILS);
  });

  it('returns null when the backend could not resolve the place (data: null)', async () => {
    mockGet.mockResolvedValue(envelope(null));

    await expect(remoteLocationService.getPlaceDetails('unknown', SESSION)).resolves.toBeNull();
  });

  it('returns null when the request fails', async () => {
    mockGet.mockRejectedValue(new Error('boom'));

    await expect(remoteLocationService.getPlaceDetails('x', SESSION)).resolves.toBeNull();
  });

  it('makes no request without a place id', async () => {
    await expect(remoteLocationService.getPlaceDetails('', SESSION)).resolves.toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
  });
});
