/**
 * The public store page (`/m/[slug]`) on the production build: the only place
 * its rendering mode is real. Jest renders the component; it cannot see what
 * Next does with the route at runtime, and the build renders no store (each is
 * rendered on its first visit), so `scripts/check-static-routes.mjs` cannot
 * see inside one either.
 *
 * On 2026-11-23 every store page answered 500 in production: the page was
 * cached (`revalidate`) while the root `not-found.tsx`, rendered in every
 * page's tree, read the locale cookie, which a cached page refuses at runtime.
 * Forcing it static fixed the 500 but emptied the request, and the French and
 * Arabic 404 came out in English. So, per locale: a real store (served by
 * tests/visual/stub-api.ts) renders, then comes from the cache, and an address
 * that is not a store is a 404 in the visitor's language. Anything in the
 * store's tree that reads the request turns the first into a 500.
 *
 * Runs once per locale (the light desktop projects).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { storePageFixture } from '../../src/test-support/public-merchant-fixtures';

import { VISUAL_REVALIDATE_SECRET } from './revalidate-secret';

test.beforeEach(({}, testInfo) => {
  const { viewport, theme } = testInfo.project.metadata as Record<string, string>;
  test.skip(viewport !== 'desktop' || theme !== 'light', 'runs once per locale');
});

const notFoundTitle = (locale: string): string => {
  const file = path.join(__dirname, '..', '..', 'src', 'messages', `${locale}.json`);
  const messages = JSON.parse(readFileSync(file, 'utf8')) as {
    notFoundPage: { title: string };
  };
  return messages.notFoundPage.title;
};

const store = storePageFixture();

test('a store renders, in the visitor’s language, then comes from the cache', async ({
  page,
}, testInfo) => {
  const { locale } = testInfo.project.metadata as { locale: string };
  const address = `/${locale}/m/${store.slug}`;

  const first = await page.goto(address);
  expect(first?.status()).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(store.name);

  // The first visit rendered and stored it; the next one is answered from the store.
  const again = await page.request.get(address);
  expect(again.status()).toBe(200);
  expect(again.headers()['x-nextjs-cache']).toBe('HIT');
});

// `not.a.store` is refused before any request (not an address at all);
// `no-such-store` is one the API answers 404 for (unknown or hidden).
for (const slug of ['not.a.store', 'no-such-store']) {
  test(`${slug}: a 404 in the visitor’s language`, async ({ page }, testInfo) => {
    const { locale } = testInfo.project.metadata as { locale: string };
    const response = await page.goto(`/${locale}/m/${slug}`);

    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(notFoundTitle(locale));
  });
}

/**
 * The takedown the API sends when a store is hidden, suspended or reopened
 * (`POST /api/revalidate/store`): the cached page goes at once, and only for
 * the right secret. Its own store (the stub counts its reads in the name), so
 * dropping it never touches the page the other tests read from the cache.
 * Once, in English: the route drops every locale.
 */
test('a takedown with the secret drops the cached page; a wrong secret changes nothing', async ({
  page,
}, testInfo) => {
  const { locale } = testInfo.project.metadata as { locale: string };
  test.skip(locale !== 'en', 'the route drops every locale at once');
  const slug = 'boulangerie-revalidate-test';
  const address = `/en/m/${slug}`;
  const nameOf = async (): Promise<string> => {
    const text = await page.getByRole('heading', { level: 1 }).innerText();
    return text;
  };
  const takedown = async (secret: string) => {
    const res = await page.request.post('/api/revalidate/store', {
      headers: { Authorization: `Bearer ${secret}` },
      data: { slug },
    });
    return res;
  };

  await page.goto(address);
  const cachedName = await nameOf();
  const cached = await page.request.get(address);
  expect(cached.headers()['x-nextjs-cache']).toBe('HIT');

  const refused = await takedown('not-the-secret-not-the-secret-0123456789');
  expect(refused.status()).toBe(401);
  const stillCached = await page.request.get(address);
  expect(stillCached.headers()['x-nextjs-cache']).toBe('HIT');
  await page.goto(address);
  expect(await nameOf()).toBe(cachedName);

  const accepted = await takedown(VISUAL_REVALIDATE_SECRET);
  expect(accepted.status()).toBe(200);
  const fresh = await page.request.get(address);
  expect(fresh.status()).toBe(200);
  expect(fresh.headers()['x-nextjs-cache']).not.toBe('HIT');
  await page.goto(address);
  expect(await nameOf()).not.toBe(cachedName);
});
