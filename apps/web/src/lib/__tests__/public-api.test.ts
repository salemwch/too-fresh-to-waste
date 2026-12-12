/** @jest-environment node */
import { PUBLIC_STORE_CACHE_SECONDS } from '@foodwaste/shared';

import { donationGoalsFixture, donationStatsFixture } from '@/test-support/donation-goals-fixtures';
import { storePageFixture } from '@/test-support/public-merchant-fixtures';

import {
  DONATION_GOALS_REVALIDATE_SECONDS,
  PUBLIC_STORE_LIST_REVALIDATE_SECONDS,
  PUBLIC_STORE_LIST_TAG,
  PUBLIC_STORE_REVALIDATE_SECONDS,
  fetchPublicMerchant,
  publicStoreTag,
  fetchPublicMerchantSlugs,
  fetchDonationGoals,
} from '../public-api';
import { SERVER_API_BASE_URL } from '../server-api-base-url';

const fetchMock = jest.fn<Promise<Response>, Parameters<typeof fetch>>();

const envelope = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ statusCode: status, message: 'ok', data }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

describe('fetchPublicMerchant', () => {
  it('returns the page from the envelope, cached for five minutes', async () => {
    fetchMock.mockResolvedValue(envelope(storePageFixture()));

    const page = await fetchPublicMerchant('boulangerie-el-menzah-ariana');

    expect(page?.name).toBe('Boulangerie El Menzah');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${SERVER_API_BASE_URL}/public/merchants/boulangerie-el-menzah-ariana`);
    expect((init as { next?: { revalidate?: number } }).next?.revalidate).toBe(
      PUBLIC_STORE_REVALIDATE_SECONDS,
    );
    expect(PUBLIC_STORE_REVALIDATE_SECONDS).toBe(PUBLIC_STORE_CACHE_SECONDS);
    // Tagged with its own store only, so a takedown drops this store and no other.
    expect((init as { next?: { tags?: string[] } }).next?.tags).toEqual([
      publicStoreTag('boulangerie-el-menzah-ariana'),
    ]);
    expect(publicStoreTag('a')).not.toBe(publicStoreTag('b'));
    // A slow API gives up rather than holding the render.
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('a hidden or unknown store is null, so the page can answer 404', async () => {
    fetchMock.mockResolvedValue(envelope(null, 404));
    await expect(fetchPublicMerchant('nobody-here')).resolves.toBeNull();
  });

  it.each(['.', '..', '../../admin/users?x=1', 'Chez-Ali', 'chez ali', '', 'x'.repeat(61)])(
    'an address no store can have (%j) is null without a request',
    async slug => {
      await expect(fetchPublicMerchant(slug)).resolves.toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([500, 502, 429])('throws on a %s, never reads it as "no store"', async status => {
    fetchMock.mockResolvedValue(envelope(null, status));
    await expect(fetchPublicMerchant('a-store')).rejects.toThrow(String(status));
  });

  it.each([
    ['no data', { statusCode: 200 }],
    ['a page without its impact', { data: { ...storePageFixture(), impact: null } }],
    ['a page without testimonials', { data: { ...storePageFixture(), testimonials: undefined } }],
  ])('throws on %s rather than rendering half a page', async (_l, body) => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
    await expect(fetchPublicMerchant('a-store')).rejects.toThrow();
  });

  it('a network failure propagates', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(fetchPublicMerchant('a-store')).rejects.toThrow('fetch failed');
  });
});

describe('fetchPublicMerchantSlugs', () => {
  it('returns the addresses, cached for an hour', async () => {
    fetchMock.mockResolvedValue(envelope({ slugs: ['a', 'b'] }));

    await expect(fetchPublicMerchantSlugs()).resolves.toEqual(['a', 'b']);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${SERVER_API_BASE_URL}/public/merchants`);
    expect((init as { next?: { revalidate?: number } }).next?.revalidate).toBe(
      PUBLIC_STORE_LIST_REVALIDATE_SECONDS,
    );
    // A takedown drops it too, so the sitemap stops listing the store.
    expect((init as { next?: { tags?: string[] } }).next?.tags).toEqual([PUBLIC_STORE_LIST_TAG]);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('an empty list is a list', async () => {
    fetchMock.mockResolvedValue(envelope({ slugs: [] }));
    await expect(fetchPublicMerchantSlugs()).resolves.toEqual([]);
  });

  it.each([
    ['a failed request', () => envelope(null, 503)],
    ['no list', () => envelope({})],
    ['a list that is not strings', () => envelope({ slugs: ['a', 2] })],
  ])('throws on %s', async (_l, response) => {
    fetchMock.mockResolvedValue(response());
    await expect(fetchPublicMerchantSlugs()).rejects.toThrow();
  });
});

describe('fetchDonationGoals', () => {
  it('returns the five goals from the stats envelope, read every five minutes', async () => {
    fetchMock.mockResolvedValue(envelope(donationStatsFixture()));

    await expect(fetchDonationGoals()).resolves.toEqual(donationGoalsFixture());
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${SERVER_API_BASE_URL}/donations/stats`);
    expect((init as { next?: { revalidate?: number } }).next?.revalidate).toBe(
      DONATION_GOALS_REVALIDATE_SECONDS,
    );
    expect(DONATION_GOALS_REVALIDATE_SECONDS).toBe(300);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('no pool yet (data null) is an empty list, not an error', async () => {
    fetchMock.mockResolvedValue(envelope(null));
    await expect(fetchDonationGoals()).resolves.toEqual([]);
  });

  it('leaves out a goal this build cannot read, keeping the others', async () => {
    const [tshirts, ...rest] = donationGoalsFixture();
    const unknown = { ...tshirts, category: 'BLANKETS' };
    const halfRead = { ...rest[0], currentAmount: 'a lot' };
    fetchMock.mockResolvedValue(envelope(donationStatsFixture([tshirts, unknown, halfRead])));

    await expect(fetchDonationGoals()).resolves.toEqual([tshirts]);
  });

  it.each([
    ['a failed request', () => envelope(null, 503)],
    ['no goals list', () => envelope({ pendingAmount: 0 })],
    ['goals that are not a list', () => envelope({ goals: 'five' })],
    ['no data at all', () => new Response(JSON.stringify({ statusCode: 200 }), { status: 200 })],
  ])('throws on %s, so the page can say the amounts are unknown', async (_l, response) => {
    fetchMock.mockResolvedValue(response());
    await expect(fetchDonationGoals()).rejects.toThrow();
  });
});
