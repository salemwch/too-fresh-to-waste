/**
 * The home page's Open Graph image, fetched from the production build: the
 * only place the real renderer (next/og: satori + resvg, ESM + WebAssembly)
 * runs, since Jest cannot load it. Jest covers the options the route hands to
 * it (`src/app/[locale]/__tests__/opengraph-image.test.ts`); this proves the
 * PNG comes out.
 *
 * Until 2026-11-03 all three answered 500: ar had no loadable font, and en and
 * fr were given an empty font list. Runs once (desktop-light-fr): the image
 * does not vary with viewport or theme. Not part of CI (tests/visual is not).
 */
import { expect, test } from '@playwright/test';

test.beforeEach(({}, testInfo) => {
  const { viewport, theme, locale } = testInfo.project.metadata as Record<string, string>;
  test.skip(viewport !== 'desktop' || theme !== 'light' || locale !== 'fr', 'runs once');
});

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

for (const locale of ['en', 'fr', 'ar']) {
  test(`/${locale} link preview is a 1200x630 PNG`, async ({ request }) => {
    const response = await request.get(`/${locale}/opengraph-image`);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toBe('image/png');
    const png = await response.body();
    expect([...png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });
}
