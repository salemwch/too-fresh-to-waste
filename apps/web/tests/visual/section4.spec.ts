import { test, expect, localePath, waitForHydration } from './fixtures';
import type { Page } from '@playwright/test';

/**
 * Section 4's pinned horizontal track ("how to use"), in a real browser.
 *
 * Vertical scroll drives a horizontal translate while the stage is pinned.
 * In Arabic the row starts at the right and overflows to the left, so the
 * track must travel the other way. It did not: every card slid off the left
 * edge, the rewards panel never came on screen, and by the end of the pin
 * the stage was empty. Screenshots only ever saw the start of the pin, so
 * nothing caught it. This walks the pin in every locale.
 *
 * Desktop only: below 1024px the section stacks and nothing travels.
 */

test.beforeEach(({}, testInfo) => {
  const { viewport, theme } = testInfo.project.metadata as { viewport: string; theme: string };
  test.skip(viewport !== 'desktop' || theme !== 'light', 'runs once per locale');
});

interface Span {
  left: number;
  right: number;
}

/** Scrolls to a point in the pin (0 = start, 1 = end) and reads where the slots are. */
async function slotsAt(page: Page, progress: number): Promise<{ cards: Span[]; rewards: Span }> {
  return page.evaluate(async at => {
    const stage = document.getElementById('how-to-use');
    const wrap = stage?.parentElement;
    if (!stage || !wrap) throw new Error('Section 4 is missing');
    const top = wrap.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, top + (wrap.offsetHeight - stage.offsetHeight) * at);
    // After a jump the observer reports first, then the loop starts, then it
    // writes the translate: wait until the track has held still for three
    // frames (a minute's worth of frames at most) instead of guessing a count.
    const track = stage.querySelector<HTMLElement>('[class*="s4-track"]');
    let last = '';
    let still = 0;
    for (let frame = 0; frame < 3600 && still < 3; frame += 1) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const now = track?.style.transform ?? '';
      still = now === last && frame > 2 ? still + 1 : 0;
      last = now;
    }
    const span = (el: Element): { left: number; right: number } => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right };
    };
    const rewards = stage.querySelector('[class*="s4-rewards-slot"]');
    if (!rewards) throw new Error('rewards slot is missing');
    return {
      cards: Array.from(stage.querySelectorAll('[class*="s4-card-slot"]')).map(span),
      rewards: span(rewards),
    };
  }, progress);
}

test('the pinned track brings the steps, then the rewards, on screen in reading order', async ({
  browser,
  locale,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const response = await page.goto(localePath(locale, '/'));
  expect(response?.status()).toBe(200);
  await waitForHydration(page, '#how-to-use');
  const width = 1280;
  const onScreen = (s: Span) => s.right > 0 && s.left < width;

  const start = await slotsAt(page, 0);
  expect(start.cards.length).toBeGreaterThan(0);
  expect(start.cards.some(onScreen), 'a step card is visible as the pin begins').toBe(true);

  const end = await slotsAt(page, 1);
  // The whole rewards panel, not a sliver: the end of the travel is where it lands.
  expect(end.rewards.left, 'rewards panel inside the left edge').toBeGreaterThanOrEqual(-1);
  expect(end.rewards.right, 'rewards panel inside the right edge').toBeLessThanOrEqual(width + 1);

  // And it travelled the reading direction: the panel came in from the side
  // the line ends on (the right in en/fr, the left in ar).
  const rtl = locale === 'ar';
  const moved = end.rewards.left - start.rewards.left;
  expect(rtl ? moved : -moved, 'travel follows the reading direction').toBeGreaterThan(0);

  await context.close();
});
