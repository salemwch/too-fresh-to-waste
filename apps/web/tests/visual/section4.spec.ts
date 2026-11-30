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

test('the three tickets are the same size, whatever their copy', async ({ browser, locale }) => {
  for (const width of [390, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    await page.goto(localePath(locale, '/'));
    await waitForHydration(page, '#how-to-use');

    // offsetWidth / offsetHeight ignore the tilt, which only rotates the paint.
    const sizes = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('#how-to-use article')).map(el => ({
        w: el.offsetWidth,
        h: el.offsetHeight,
      })),
    );
    expect(sizes).toHaveLength(3);
    const [first] = sizes;
    for (const size of sizes) {
      expect(Math.abs(size.w - (first?.w ?? 0)), `${locale} @${width}: width`).toBeLessThanOrEqual(
        1,
      );
      expect(Math.abs(size.h - (first?.h ?? 0)), `${locale} @${width}: height`).toBeLessThanOrEqual(
        1,
      );
    }
    await context.close();
  }
});

test('the wave is drawn over the foot of Section 3’s bag, not under it', async ({
  browser,
  locale,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(localePath(locale, '/'));
  await waitForHydration(page, '#how-to-use');
  // Bring the bag's foot, where it meets the wave, to the middle of the screen:
  // hit-testing only sees what is in the viewport.
  await page.evaluate(() => {
    const bag = document.querySelector('img[src*="bag"]')?.getBoundingClientRect();
    if (bag) window.scrollBy(0, bag.bottom - window.innerHeight / 2);
  });
  await page.waitForTimeout(900);

  const onTop = await page.evaluate(() => {
    const img = document.querySelector<HTMLElement>('img[src*="bag"]');
    const wave = document.querySelector('#how-to-use')?.parentElement?.querySelector('svg');
    if (!img || !wave) return null;
    // Whether the bag reaches the wave depends on how tall the copy beside it
    // is (French cards are taller), so make them overlap: nudge the image down
    // until its foot sits inside the wave's solid band. Moving the image within
    // its own wrapper changes nothing about which layer paints on top.
    // Bring the wave's solid band to mid-screen first: hit-testing sees only
    // the viewport, and the bag's own foot may be far above it.
    window.scrollBy(0, wave.getBoundingClientRect().bottom - window.innerHeight / 2);
    const waveBox = wave.getBoundingClientRect();
    const target = waveBox.bottom - 10;
    const shift = Math.max(0, target - img.getBoundingClientRect().bottom + 4);
    img.style.transform = `translateY(${shift}px)`;
    const bag = img.getBoundingClientRect();
    // The wave takes no pointer events, so hit-testing would look through it.
    // Hit-testing follows paint order, so let it be hit for the probe only.
    wave.style.pointerEvents = 'auto';
    wave.querySelectorAll('path').forEach(p => (p.style.pointerEvents = 'auto'));
    const hit = document.elementFromPoint(bag.left + bag.width / 2, target);
    wave.style.pointerEvents = '';
    img.style.transform = '';
    return Boolean(hit && wave.contains(hit));
  });

  expect(onTop).toBe(true);
  await context.close();
});

test('each ticket’s notches meet its perforation, and the code reads left to right', async ({
  browser,
  locale,
}) => {
  for (const width of [390, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    await page.goto(localePath(locale, '/'));
    await waitForHydration(page, '#how-to-use');

    const report = await page.evaluate(() => ({
      // The notch is drawn at 100% - 69px (Section4.module.css --perf-at); the
      // dash's centre is the perforation's top edge plus half its 2px border.
      gaps: Array.from(document.querySelectorAll<HTMLElement>('#how-to-use article')).map(
        article => {
          const perf = article.querySelector<HTMLElement>('[class*="s4-perf"]');
          return perf ? article.offsetHeight - (perf.offsetTop + 1) : -1;
        },
      ),
      digits: Array.from(document.querySelectorAll('[data-code-digit]')).map(el => ({
        text: el.textContent ?? '',
        x: el.getBoundingClientRect().left,
      })),
    }));

    for (const gap of report.gaps) {
      expect(Math.abs(gap - 69), `${locale} @${width}: notch vs perforation`).toBeLessThanOrEqual(
        2,
      );
    }
    // In Arabic too: a code is typed and read left to right.
    const xs = report.digits.map(d => d.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    // The sample is four digits, like a real pickup code (Section4 SAMPLE_CODE).
    expect(report.digits.map(d => d.text).join('')).toBe('4827');
    await context.close();
  }
});
