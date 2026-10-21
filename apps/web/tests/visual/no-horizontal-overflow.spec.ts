import { test, expect, type Page } from '@playwright/test';

/**
 * No marketing page may be wider than a phone.
 *
 * On 2026-10-18 the homepage was 36px wider than a 360px screen. The
 * scroll-reveal entrances (`.sr-left` / `.sr-right`, globals.css) start 60px to
 * the side, and until a section scrolls into view those elements stick out of
 * it. `overflow-x: clip` on `<html>` did not stop it on Android Chrome, which
 * widened the layout viewport to fit them: the whole page slid sideways and a
 * white strip appeared on the right. Each section that uses those entrances
 * now clips its own overflow; this spec is what keeps it that way.
 *
 * It runs on the phone projects only, with motion ON: the visual projects run
 * under reduced motion, where the entrances have no transform, so the defect
 * is invisible there.
 */

const ROUTES = [
  '/',
  '/companies',
  '/consumer',
  '/esg',
  '/food-waste-facts',
  '/partners',
  '/heroes',
  '/how-to-collect',
  '/marketplace-surprise-bag',
  // The rollout map, whose note now shows on phones inside a narrow card.
  '/dream',
] as const;

test.use({ contextOptions: { reducedMotion: 'no-preference' } });

async function overflowReport(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const viewport = root.clientWidth;
    // The few widest offenders, so a failure says where to look.
    const offenders = Array.from(document.querySelectorAll('body *'))
      .map(el => ({ el, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && (box.right > viewport + 1 || box.left < -1))
      .slice(0, 5)
      .map(({ el, box }) => ({
        tag: el.tagName.toLowerCase(),
        className: (el.getAttribute('class') ?? '').slice(0, 80),
        left: Math.round(box.left),
        right: Math.round(box.right),
      }));
    return { overflow: root.scrollWidth - viewport, offenders };
  });
}

test.describe('no horizontal overflow on phones', () => {
  for (const path of ROUTES) {
    test(path, async ({ page }, testInfo) => {
      test.skip(testInfo.project.metadata?.viewport !== 'mobile', 'phones only');
      const locale = (testInfo.project.metadata?.locale as string | undefined) ?? 'en';

      await page.addInitScript(() => {
        try {
          window.localStorage.setItem('cookie-consent', 'accepted');
        } catch {
          // Storage unavailable: the banner shows, which does not change width.
        }
      });
      // `load` plus fonts, not `networkidle`: width depends on layout and the web
      // fonts, not on lazy images or prefetches. Waiting for those to go quiet
      // (Playwright marks `networkidle` DISCOURAGED) timed out at random routes
      // when three projects shared one server (2026-10-21).
      const response = await page.goto(`/${locale}${path === '/' ? '' : path}`, {
        waitUntil: 'load',
      });
      expect(response?.status(), `${path} should serve 200`).toBe(200);
      await page.evaluate(() => document.fonts.ready);

      // On load, before anything below the fold has revealed: the state that broke.
      const onLoad = await overflowReport(page);
      expect(onLoad.overflow, JSON.stringify(onLoad.offenders)).toBeLessThanOrEqual(0);

      // And while scrolling, with entrances mid-flight.
      await page.evaluate(async () => {
        const step = Math.floor(window.innerHeight * 0.6);
        for (let y = 0; y < document.body.scrollHeight; y += step) {
          window.scrollTo(0, y);
          await new Promise(resolve => setTimeout(resolve, 150));
        }
      });
      const scrolled = await overflowReport(page);
      expect(scrolled.overflow, JSON.stringify(scrolled.offenders)).toBeLessThanOrEqual(0);
    });
  }
});
