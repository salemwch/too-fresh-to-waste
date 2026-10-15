import { test, expect, localePath, waitForHydration } from './fixtures';

/**
 * Section 4 ("three steps") and the Rewards jar under it, in a real browser.
 *
 * Section 4 used to be a 300vh pinned stage whose vertical scroll drove a
 * horizontal track, with the rewards riding at its end. In Arabic the track
 * once ran the wrong way and the rewards never came on screen; at its start
 * edge the rewards copy was clipped in every locale. It is three paper tickets
 * in normal flow now, and the rewards are their own section (§19-E37). What is
 * pinned here is what the old version broke: everything reachable by plain
 * vertical scrolling, inside the viewport, in every locale and width.
 */

test.beforeEach(({}, testInfo) => {
  const { viewport, theme } = testInfo.project.metadata as { viewport: string; theme: string };
  test.skip(viewport !== 'desktop' || theme !== 'light', 'runs once per locale');
});

for (const width of [320, 390, 768, 1280]) {
  test(`the tickets and the jar sit in the page at ${width}px, nothing travels sideways`, async ({
    browser,
    locale,
  }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    const response = await page.goto(localePath(locale, '/'));
    expect(response?.status()).toBe(200);
    await waitForHydration(page, '#how-to-use');

    for (const selector of ['#how-to-use', '#rewards']) {
      await page.locator(selector).scrollIntoViewIfNeeded();
      // Let the scroll reveal finish before measuring: it starts 40px low.
      await page.waitForTimeout(900);
    }

    const report = await page.evaluate(() => {
      const box = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right };
      };
      return {
        innerWidth: window.innerWidth,
        stageHeight: document.getElementById('how-to-use')?.getBoundingClientRect().height ?? 0,
        tickets: Array.from(document.querySelectorAll('#how-to-use ol > li')).map(box),
        jar: box(document.querySelector('#rewards [data-mark="jar"]') ?? document.body),
        pinned: Array.from(document.querySelectorAll('#how-to-use, #how-to-use *')).some(
          el => getComputedStyle(el).position === 'sticky',
        ),
      };
    });

    expect(report.tickets).toHaveLength(3);
    for (const ticket of report.tickets) {
      // A ticket tilts by up to 2.5deg, so allow its corners a few pixels.
      expect(ticket.left, 'ticket inside the start edge').toBeGreaterThanOrEqual(-4);
      expect(ticket.right, 'ticket inside the end edge').toBeLessThanOrEqual(report.innerWidth + 4);
    }
    expect(report.jar.left).toBeGreaterThanOrEqual(0);
    expect(report.jar.right).toBeLessThanOrEqual(report.innerWidth);
    expect(report.pinned, 'nothing in Section 4 is pinned any more').toBe(false);
    // Sized by its content: the old stage was a full viewport of mostly empty teal.
    expect(report.stageHeight).toBeLessThan(width < 900 ? 2600 : 1100);

    await context.close();
  });
}
