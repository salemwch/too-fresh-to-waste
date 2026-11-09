/**
 * What GooglePlacesService logs when Google fails: the status and the message,
 * never the axios error. An AxiosError serialises (toJSON) with its request
 * config, whose headers hold the Places API key, and the answer body it
 * carries is Google's, not ours.
 */

import { HttpException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosError, AxiosHeaders, type AxiosInstance } from 'axios';

import { PhoneNumberService } from '../../../common/services/phone-number.service';
import { GooglePlacesService } from '../google-places.service';

const API_KEY = 'places-key-that-must-never-be-logged';
const ECHOED = 'body-google-sent-back';

describe('GooglePlacesService logging when Google fails', () => {
  const googleGet = jest.fn();
  const googlePost = jest.fn();
  let service: GooglePlacesService;
  let logged: jest.SpyInstance[];

  /** The error axios throws, holding the key in its request headers. */
  const googleFails = (status: number): AxiosError => {
    const config = { headers: new AxiosHeaders({ 'X-Goog-Api-Key': API_KEY }) };
    return new AxiosError(
      `Request failed with status code ${status}`,
      String(status),
      config,
      {},
      {
        status,
        statusText: 'error',
        data: { error: { message: ECHOED } },
        headers: {},
        config,
      },
    );
  };

  const loggedText = (): string => JSON.stringify(logged.flatMap(spy => spy.mock.calls));

  beforeEach(() => {
    jest.spyOn(axios, 'create').mockReturnValue({
      get: googleGet,
      post: googlePost,
    } as unknown as AxiosInstance);
    logged = (['log', 'warn', 'error', 'debug'] as const).map(level =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
    const config = {
      getOrThrow: () => API_KEY,
      get: (_key: string, fallback: unknown) => fallback,
    } as unknown as ConfigService;
    service = new GooglePlacesService(config, new PhoneNumberService());
  });

  afterEach(() => {
    jest.restoreAllMocks();
    googleGet.mockReset();
    googlePost.mockReset();
  });

  it('place details: null, and the log has the status and message only', async () => {
    googleGet.mockRejectedValue(googleFails(500));

    expect(await service.getPlaceDetailsById('ChIJplace')).toBeNull();

    const text = loggedText();
    expect(text).toContain('Request failed with status code 500');
    expect(text).toContain('"status":500');
    expect(text).not.toContain(API_KEY);
    expect(text).not.toContain(ECHOED);
  });

  it('autocomplete: no suggestions, and the log has the status and message only', async () => {
    googlePost.mockRejectedValue(googleFails(500));

    expect(await service.autocomplete('Cafe Tunis')).toEqual([]);

    const text = loggedText();
    expect(text).toContain('Request failed with status code 500');
    expect(text).not.toContain(API_KEY);
    expect(text).not.toContain(ECHOED);
  });

  it('autocomplete refused (403): GEOCODING_UNAVAILABLE, still without the key in the log', async () => {
    googlePost.mockRejectedValue(googleFails(403));

    await expect(service.autocomplete('Cafe Tunis')).rejects.toBeInstanceOf(HttpException);

    const text = loggedText();
    expect(text).toContain('"status":403');
    expect(text).not.toContain(API_KEY);
  });

  it('something that is not an axios error: its message, no status', async () => {
    googlePost.mockRejectedValue(new Error(`socket closed ${ECHOED}`));

    expect(await service.autocomplete('Cafe Tunis')).toEqual([]);

    expect(loggedText()).toContain(`socket closed ${ECHOED}`);
    expect(loggedText()).not.toContain('"status":');
  });

  it('the listing phone lookup: null, and the key is not logged', async () => {
    googleGet.mockRejectedValue(googleFails(403));

    expect(await service.getListingPhone('ChIJplace')).toBeNull();

    const text = loggedText();
    expect(text).toContain('"status":403');
    expect(text).not.toContain(API_KEY);
  });
});
