/**
 * Google Analytics consent, in a real browser against the production build.
 *
 * What the browser actually requests is the evidence here, not what the
 * components render: every request to a Google host is recorded. gtag.js is
 * allowed to load for real so its own behaviour is tested, but its /g/collect
 * beacons are answered locally, so no test traffic reaches the GA property.
 *
 * Needs a build with NEXT_PUBLIC_GA_MEASUREMENT_ID and
 * NEXT_PUBLIC_ENABLE_ANALYTICS=true (both in apps/web/.env). Runs once, in the
 * desktop-light-fr project: consent does not vary with viewport or theme.
 * Not part of CI (tests/visual is not), like no-horizontal-overflow.spec.ts.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const GOOGLE = /googletagmanager\.com|google-analytics\.com|doubleclick\.net/;
const COLLECT = /\/g\/collect/;

test.beforeEach(({}, testInfo) => {
  const { viewport, theme, locale } = testInfo.project.metadata as Record<string, string>;
  test.skip(viewport !== 'desktop' || theme !== 'light' || locale !== 'fr', 'runs once');
});

async function recordGoogle(context: BrowserContext): Promise<string[]> {
  const seen: string[] = [];
  await context.route(COLLECT, route => route.fulfill({ status: 204, body: '' }));
  context.on('request', request => {
    if (GOOGLE.test(request.url())) seen.push(request.url());
  });
  return seen;
}

const gtagScripts = (page: Page) =>
  page.locator('script[src*="googletagmanager.com/gtag/js"]').count();
/** Load, idle, and gtag's first hit. */
const settle = (page: Page) => page.waitForTimeout(4000);

test('nothing reaches Google before Accept; Accept starts GA once; withdrawal stops it', async ({
  page,
  context,
}) => {
  const google = await recordGoogle(context);
  const banner = page.getByRole('dialog');

  await test.step('a fresh visit, browsing on: no request, nothing stored', async () => {
    await page.goto('/fr', { waitUntil: 'networkidle' });
    await settle(page);
    await expect(banner).toBeVisible();
    await page.locator('footer a[href$="/partners"]').first().click();
    await page.waitForURL(/\/partners/);
    await settle(page);
    expect(google).toEqual([]);
    expect(await gtagScripts(page)).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem('cookie-consent'))).toBeNull();
  });

  await test.step('Accept: recorded, then gtag.js once', async () => {
    await banner.getByRole('button', { name: 'Accepter' }).click();
    await settle(page);
    expect(await page.evaluate(() => localStorage.getItem('cookie-consent'))).toBe('accepted');
    expect(google.some(url => url.includes('/gtag/js'))).toBe(true);
    expect(await gtagScripts(page)).toBe(1);
  });

  await test.step('a client-side navigation initialises nothing again', async () => {
    const configs = () =>
      page.evaluate(
        () => (window.dataLayer ?? []).filter(e => (e as unknown[])[0] === 'config').length,
      );
    const before = await configs();
    await page.locator('footer a[href$="/consumer"]').first().click();
    await page.waitForURL(/\/consumer/);
    await settle(page);
    expect(await gtagScripts(page)).toBe(1);
    expect(await configs()).toBe(before);
  });

  await test.step('withdrawal through "Cookie settings" stops measurement at once', async () => {
    const beacons = () => google.filter(url => COLLECT.test(url)).length;
    // Control: GA was measuring, so "no beacon after" below means something.
    expect(beacons()).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Paramètres des cookies' }).click();
    await expect(banner.getByText('Les cookies d’analyse sont activés.')).toBeVisible();
    await banner.getByRole('button', { name: 'Refuser' }).click();

    const sent = beacons();
    await page.locator('footer a[href$="/partners"]').first().click();
    await page.waitForURL(/\/partners/);
    await settle(page);
    expect(beacons()).toBe(sent);
    const gaCookies = (await context.cookies()).filter(c => /^_ga(_|$)/.test(c.name));
    expect(gaCookies).toEqual([]);
  });
});

for (const [stored, starts] of [
  ['accepted', true],
  ['declined', false],
  ['not-a-choice', false],
] as const) {
  test(`a later visit with "${stored}" stored: GA ${starts ? 'starts' : 'stays off'}`, async ({
    page,
    context,
  }) => {
    const google = await recordGoogle(context);
    await context.addInitScript(value => localStorage.setItem('cookie-consent', value), stored);

    await page.goto('/ar', { waitUntil: 'networkidle' });
    await settle(page);

    expect(google.some(url => url.includes('/gtag/js'))).toBe(starts);
    // An invalid value is no choice: the visitor is asked again.
    await expect(page.getByRole('dialog')).toBeVisible({ visible: stored === 'not-a-choice' });
  });
}

test('Decline on a first visit: nothing from Google, on reload either', async ({
  page,
  context,
}) => {
  const google = await recordGoogle(context);
  await page.goto('/fr/consumer', { waitUntil: 'networkidle' });
  await page.getByRole('dialog').getByRole('button', { name: 'Refuser' }).click();
  await settle(page);
  await page.reload({ waitUntil: 'networkidle' });
  await settle(page);

  expect(google).toEqual([]);
});

test('the cookie policy reopens the banner', async ({ page, context }) => {
  await context.addInitScript(() => localStorage.setItem('cookie-consent', 'declined'));
  await page.goto('/fr/cookie-policy', { waitUntil: 'networkidle' });

  await page.getByRole('button', { name: 'Modifier mon choix de cookies' }).click();

  await expect(page.getByRole('dialog')).toBeVisible();
});
