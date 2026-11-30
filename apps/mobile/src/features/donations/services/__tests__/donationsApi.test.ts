/**
 * `GET /donations/stats` answers `data: null` while no pool is shown: the API
 * never creates one on a read (owner, 2026-11-14). The screen tests mock the
 * hook, so this pins the seam they skip: the request, through the real
 * `unwrapBackendResponse`, to the value the hook receives. A null that turned
 * into a throw here would show "could not load" instead of "no season".
 */

const mockGet = jest.fn();
jest.mock('@/services/apiClient', () => ({
  ...jest.requireActual<typeof import('@/services/apiClient')>('@/services/apiClient'),
  apiClient: { get: (...a: unknown[]) => mockGet(...a) },
}));

import { donationsApi } from '../donationsApi';

const envelope = (data: unknown) => ({ data: { status: 200, message: 'ok', data } });

describe('donationsApi.getCurrentStats', () => {
  beforeEach(() => mockGet.mockReset());

  it('no pool shown: resolves null, it does not throw', async () => {
    mockGet.mockResolvedValue(envelope(null));

    await expect(donationsApi.getCurrentStats()).resolves.toBeNull();
    expect(mockGet).toHaveBeenCalledWith('/donations/stats', {});
  });

  it('a pool: resolves its stats as sent', async () => {
    const pool = { totalDonations: 120, targetAmount: 480, status: 'active', season: 3 };
    mockGet.mockResolvedValue(envelope(pool));

    await expect(donationsApi.getCurrentStats()).resolves.toEqual(pool);
  });

  it('a reply with no data field is a failure, not "no pool"', async () => {
    mockGet.mockResolvedValue({ data: { status: 200, message: 'ok' } });

    await expect(donationsApi.getCurrentStats()).rejects.toBeInstanceOf(Error);
  });

  it('a failed request rejects', async () => {
    mockGet.mockRejectedValue(new Error('Network Error'));

    await expect(donationsApi.getCurrentStats()).rejects.toBeInstanceOf(Error);
  });
});
