/**
 * The unauthenticated marketing endpoints. The shared client is loaded on the
 * first call (2026-10-27), so the marketing pages' first load carries no
 * axios; every method must still reach the right endpoint, with its payload,
 * and hand back the client's response untouched.
 */
import { apiClient } from '@/lib/api-client';

import { publicService } from '../public.service';

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn() },
}));

const get = apiClient.get as jest.Mock;
const post = apiClient.post as jest.Mock;

beforeEach(() => {
  get.mockReset();
  post.mockReset();
});

describe.each([
  ['getImpact', () => publicService.getImpact(), '/public/impact'],
  ['getZones', () => publicService.getZones(), '/public/geozones'],
  ['getSeason', () => publicService.getSeason(), '/public/season'],
  // Not under /public: that controller returns counts only, never people.
  ['getHeroes', () => publicService.getHeroes(), '/heroes'],
])('%s', (_name, call, path) => {
  it(`reads ${path} and returns the client's response as it came`, async () => {
    const response = { data: { data: { marker: path } } };
    get.mockResolvedValue(response);

    await expect(call()).resolves.toBe(response);
    expect(get).toHaveBeenCalledWith(path);
    expect(post).not.toHaveBeenCalled();
  });

  it('passes a failure through for the hook to show', async () => {
    const failure = new Error('Network Error');
    get.mockRejectedValue(failure);

    await expect(call()).rejects.toBe(failure);
  });
});

describe('joinWaitlist', () => {
  it('posts the form to /public/waitlist and returns the response', async () => {
    const payload = { email: 'a@b.tn', zone: 'sfax', audience: 'consumer' as const };
    const response = { data: { data: null } };
    post.mockResolvedValue(response);

    await expect(publicService.joinWaitlist(payload)).resolves.toBe(response);
    expect(post).toHaveBeenCalledWith('/public/waitlist', payload);
    expect(get).not.toHaveBeenCalled();
  });
});
