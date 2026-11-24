/**
 * @jest-environment node
 *
 * POST /api/revalidate/store: the API calls it when a store's public page
 * changes (hidden, suspended, rejected, closed, reactivated), so the store
 * page leaves the site at once instead of after the five-minute expiry.
 *
 * Only a caller holding the shared secret may drop a page: anyone else could
 * otherwise make every visitor wait on a fresh render. It refuses when the
 * website has no secret configured (or one too short to be one), and never
 * revalidates anything on a refusal.
 */
import {
  STORE_PAGE_REVALIDATE_PATH,
  STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH,
} from '@foodwaste/shared';
import { revalidatePath, revalidateTag } from 'next/cache';
import { NextRequest } from 'next/server';

import { POST } from '../app/api/revalidate/store/route';
import { locales } from '../i18n/config';
import { PUBLIC_STORE_LIST_TAG, publicStoreTag } from '../lib/public-api';

jest.mock('next/cache', () => ({ revalidatePath: jest.fn(), revalidateTag: jest.fn() }));

const SECRET = 's'.repeat(STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH);
const ENV = 'STORE_PAGE_REVALIDATE_SECRET';

const call = (body: unknown, authorization?: string) =>
  POST(
    new NextRequest(new URL(STORE_PAGE_REVALIDATE_PATH, 'https://example.test'), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(authorization === undefined ? {} : { authorization }),
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );

const nothingRevalidated = () => {
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(revalidateTag).not.toHaveBeenCalled();
};

beforeEach(() => {
  jest.mocked(revalidatePath).mockClear();
  jest.mocked(revalidateTag).mockClear();
  process.env[ENV] = SECRET;
});

afterAll(() => {
  delete process.env[ENV];
});

it('is served at the path the API calls', () => {
  expect(STORE_PAGE_REVALIDATE_PATH).toBe('/api/revalidate/store');
});

describe('refuses', () => {
  it('a call with no secret', async () => {
    const reply = await call({ slug: 'boulangerie-lac' });

    expect(reply.status).toBe(401);
    nothingRevalidated();
  });

  it.each([
    ['a wrong secret', `Bearer ${'x'.repeat(STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH)}`],
    ['the secret with one character more', `Bearer ${SECRET}x`],
    ['the secret with one character less', `Bearer ${SECRET.slice(1)}`],
    ['the secret without the Bearer scheme', SECRET],
    ['an empty bearer', 'Bearer '],
  ])('%s', async (_case, authorization) => {
    const reply = await call({ slug: 'boulangerie-lac' }, authorization);

    expect(reply.status).toBe(401);
    nothingRevalidated();
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['too short to be a secret', 's'.repeat(STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH - 1)],
  ])('every call while the secret on the website is %s', async (_case, configured) => {
    if (configured === undefined) {
      delete process.env[ENV];
    } else {
      process.env[ENV] = configured;
    }

    // Even a caller sending exactly what is configured is refused.
    const reply = await call({ slug: 'boulangerie-lac' }, `Bearer ${configured ?? ''}`);

    expect(reply.status).toBe(503);
    nothingRevalidated();
  });

  it.each([
    ['no slug', {}],
    ['a slug that is no store address', { slug: '../admin' }],
    ['a slug that is not a string', { slug: 42 }],
    ['a body that is not JSON', 'slug=boulangerie-lac'],
  ])('%s, with the right secret', async (_case, body) => {
    const reply = await call(body, `Bearer ${SECRET}`);

    expect(reply.status).toBe(400);
    nothingRevalidated();
  });
});

describe('with the right secret and a store address', () => {
  it("drops that store's page in every locale, its data, and the sitemap's store list", async () => {
    const reply = await call({ slug: 'boulangerie-lac' }, `Bearer ${SECRET}`);

    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ revalidated: true });
    expect(
      jest
        .mocked(revalidatePath)
        .mock.calls.map(([path]) => path)
        .sort(),
    ).toEqual([...locales.map(locale => `/${locale}/m/boulangerie-lac`), '/sitemap.xml'].sort());
    // Expired, not stale-while-revalidate: the next visitor must not get the old page.
    expect(revalidateTag).toHaveBeenCalledWith(publicStoreTag('boulangerie-lac'), { expire: 0 });
    expect(revalidateTag).toHaveBeenCalledWith(PUBLIC_STORE_LIST_TAG, { expire: 0 });
    expect(revalidateTag).toHaveBeenCalledTimes(2);
  });

  it('accepts the scheme in any case, as RFC 9110 allows', async () => {
    const reply = await call({ slug: 'boulangerie-lac' }, `bearer ${SECRET}`);

    expect(reply.status).toBe(200);
  });

  it('is never cached', async () => {
    const reply = await call({ slug: 'boulangerie-lac' }, `Bearer ${SECRET}`);

    expect(reply.headers.get('cache-control')).toBe('no-store');
  });
});
