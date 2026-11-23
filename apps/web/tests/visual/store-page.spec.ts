/**
 * The public store page (`/m/[slug]`) on the production build: the only place
 * its rendering mode is real. Jest renders the component; it cannot see what
 * Next does with the route at runtime.
 *
 * On 2026-11-23 every store page answered 500 in production: the page was
 * cached (`revalidate`), and the root `not-found.tsx`, rendered in every
 * page's tree, reads the locale cookie, which a cached page refuses at
 * runtime. Forcing it static fixed the 500 but emptied the headers, and the
 * French and Arabic 404 came out in English. This build has no API, so the
 * address checked here is one the page refuses before any request (not a
 * store address at all): it must be a 404, in the visitor's language.
 *
 * Runs once per locale (the light desktop projects).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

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

test('an address that is not a store is a 404 in the visitor’s language', async ({
  page,
}, testInfo) => {
  const { locale } = testInfo.project.metadata as { locale: string };
  const response = await page.goto(`/${locale}/m/not.a.store`);

  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(notFoundTitle(locale));
});
