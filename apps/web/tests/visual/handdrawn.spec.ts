import { test, expect, localePath } from './fixtures';
import type { Browser, BrowserContextOptions, Page } from '@playwright/test';

/**
 * Hand-drawn marks on the homepage (DESIGN.md §13.14).
 *
 * Behaviour, not pixels. jsdom cannot lay out a page or evaluate a media
 * query, so the three things the marks promise are checked here, in a real
 * browser against the production build:
 *
 *  1. They never push the page sideways or hang off it, at any width, in any
 *     locale - the long French and the Arabic copy included.
 *  2. The hero note never sits on other hero text.
 *  3. They animate only when they can finish: drawn from the start with JS off
 *     or under reduced motion, and a reveal mark stays unpainted until its
 *     section reveals.
 *
 * Runs once per locale (the light desktop projects): the width sweep inside
 * each test covers the viewports, so the other projects would only repeat it.
 */

const WIDTHS = [320, 375, 640, 768, 1280] as const;

/** The `sm` breakpoint, below which the hero note is left out (§13.14 Responsive). */
const SM = 640;

/** Every mark the homepage renders, by kind, whether or not it is shown. */
const EXPECTED = { circle: 2, underline: 3, highlight: 1, spark: 2, note: 4 } as const;

test.beforeEach(({}, testInfo) => {
  const { viewport, theme } = testInfo.project.metadata as { viewport: string; theme: string };
  test.skip(viewport !== 'desktop' || theme !== 'light', 'runs once per locale');
});

async function open(page: Page, locale: string, { hydrated = true } = {}): Promise<void> {
  const response = await page.goto(localePath(locale, '/'));
  expect(response?.status()).toBe(200);
  if (hydrated) {
    // Settled, not merely loaded: Section 4's styled-jsx rules only arrive with
    // hydration (they are missing from the server HTML - a defect older than
    // these marks), and until then the section has no padding at all. Waited
    // on directly: `networkidle` never comes under the fixture's frozen clock.
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('style')).some(s =>
        s.textContent?.includes('.s4-pinned'),
      ),
    );
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

type Rect = { left: number; right: number; top: number; bottom: number };

const overlaps = (a: Rect, b: Rect): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

test('every mark stays on the page, at every width', async ({ visualPage, locale }) => {
  for (const width of WIDTHS) {
    await visualPage.setViewportSize({ width, height: 900 });
    await open(visualPage, locale);

    const report = await visualPage.evaluate(() => {
      const marks = Array.from(document.querySelectorAll<SVGElement | HTMLElement>('[data-mark]'));
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        counts: marks.reduce<Record<string, number>>((acc, el) => {
          const kind = el.getAttribute('data-mark') ?? '';
          // Arrows live inside notes; they are counted as part of them.
          if (kind !== 'arrow') acc[kind] = (acc[kind] ?? 0) + 1;
          return acc;
        }, {}),
        shown: marks
          .map(el => ({
            // The word it marks, so a failure names the mark, not just its kind.
            kind: `${el.getAttribute('data-mark')} (${el.closest('.hd-word, [data-mark="note"]')?.textContent ?? ''})`,
            rect: el.getBoundingClientRect(),
          }))
          .filter(({ rect }) => rect.width > 0 && rect.height > 0)
          .map(({ kind, rect }) => ({ kind, left: rect.left, right: rect.right })),
      };
    });

    expect(report.counts, `${locale} @${width}: marks rendered`).toEqual(EXPECTED);
    expect(report.scrollWidth, `${locale} @${width}: no sideways scroll`).toBeLessThanOrEqual(
      report.innerWidth,
    );
    for (const mark of report.shown) {
      expect(mark.left, `${locale} @${width}: ${mark.kind} left edge`).toBeGreaterThanOrEqual(-1);
      expect(mark.right, `${locale} @${width}: ${mark.kind} right edge`).toBeLessThanOrEqual(
        report.innerWidth + 1,
      );
    }
  }
});

test('the hero note sits clear of the hero copy, and only where there is room', async ({
  visualPage,
  locale,
}) => {
  for (const width of WIDTHS) {
    await visualPage.setViewportSize({ width, height: 900 });
    await open(visualPage, locale);

    const note = visualPage.locator('#hero [data-mark="note"]');
    if (width < SM) {
      await expect(note, `${locale} @${width}`).toBeHidden();
      continue;
    }
    await expect(note, `${locale} @${width}`).toBeVisible();

    const { noteRect, others } = await visualPage.evaluate(() => {
      const rect = (el: Element): Rect => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const hero = document.getElementById('hero');
      const noteEl = hero?.querySelector('[data-mark="note"]');
      const label = noteEl?.parentElement;
      // Everything the note could land on: the headline, the paragraph, the
      // stat, the bullets and the two buttons. Its own anchor label is the one
      // thing it is meant to sit beside, so it is not in the list.
      const targets = Array.from(hero?.querySelectorAll('h1, p, ul, a') ?? []).filter(
        el => el !== label && !el.contains(noteEl ?? null),
      );
      const stat = label?.previousElementSibling;
      return {
        noteRect: noteEl ? rect(noteEl) : null,
        others: [...targets, ...(stat ? [stat] : [])].map(rect),
      };
    });

    expect(noteRect).not.toBeNull();
    for (const other of others) {
      expect(
        overlaps(noteRect as Rect, other),
        `${locale} @${width}: note overlaps hero text`,
      ).toBe(false);
    }
  }
});

async function freshPage(browser: Browser, options: BrowserContextOptions): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  return context.newPage();
}

const style = (page: Page, selector: string, property: 'animationName' | 'visibility') =>
  page
    .locator(selector)
    .first()
    .evaluate((el, prop) => getComputedStyle(el)[prop], property);

const HERO_STROKE = '#hero [data-mark="circle"] .hd-stroke';
const HIGHLIGHT = '[data-mark="highlight"]';
const HIGHLIGHT_INK = '[data-mark="highlight"] .hd-fill';

test('draws on with motion allowed: the hero on load, a section mark on its reveal', async ({
  browser,
  locale,
}) => {
  const page = await freshPage(browser, { reducedMotion: 'no-preference' });
  await open(page, locale);

  expect(await style(page, HERO_STROKE, 'animationName')).toBe('hd-draw');
  // Below the fold and not yet revealed: not painted, so it cannot show
  // drawn and then redraw.
  expect(await style(page, HIGHLIGHT, 'visibility')).toBe('hidden');

  await page.locator(HIGHLIGHT).scrollIntoViewIfNeeded();
  await expect(page.locator('#app')).toHaveAttribute('data-revealed', 'true');
  expect(await style(page, HIGHLIGHT, 'visibility')).toBe('visible');
  expect(await style(page, HIGHLIGHT_INK, 'animationName')).toBe('hd-sweep');

  await page.context().close();
});

test('draws from nothing to the full stroke, and leaves no dash behind', async ({
  browser,
  locale,
}) => {
  const page = await freshPage(browser, { reducedMotion: 'no-preference' });
  await open(page, locale);

  const draw = await page.evaluate(() => {
    const rules = Array.from(document.styleSheets).flatMap(sheet => {
      try {
        return Array.from(sheet.cssRules);
      } catch {
        return [];
      }
    });
    const keyframes = rules.find(
      (r): r is CSSKeyframesRule => r instanceof CSSKeyframesRule && r.name === 'hd-draw',
    );
    const frame = (key: string) =>
      Array.from(keyframes?.cssRules ?? []).find(
        (r): r is CSSKeyframeRule => r instanceof CSSKeyframeRule && r.keyText === key,
      )?.style;
    const shaft = document.querySelector('#hero [data-mark="arrow"] .hd-stroke:not(.hd-head)');
    const head = document.querySelector('#hero [data-mark="arrow"] .hd-head');
    const seconds = (el: Element | null) =>
      parseFloat(el ? getComputedStyle(el).animationDelay : 'NaN');
    return {
      from: frame('0%')?.strokeDashoffset,
      to: frame('100%')?.strokeDashoffset,
      fill: getComputedStyle(document.querySelector('#hero [data-mark="circle"] .hd-stroke')!)
        .animationFillMode,
      shaftDelay: seconds(shaft),
      headDelay: seconds(head),
    };
  });

  // Undrawn to drawn - never the reverse, which would erase the mark.
  expect(parseFloat(draw.from ?? 'NaN')).toBeGreaterThanOrEqual(1);
  expect(parseFloat(draw.to ?? 'NaN')).toBe(0);
  // Backwards only: hidden through its delay, then back to the dash-free base
  // style once done, so a browser that mishandles pathLength is never left dotted.
  expect(draw.fill).toBe('backwards');
  // The arrowhead follows its shaft rather than drawing alongside it.
  expect(draw.headDelay).toBeGreaterThan(draw.shaftDelay);

  await page.context().close();
});

test('every mark waiting for a reveal gets one, once the page is read through', async ({
  browser,
  locale,
}) => {
  const page = await freshPage(browser, { reducedMotion: 'no-preference' });
  await open(page, locale);

  const waiting = await page.locator('.hd-play-reveal').count();
  expect(waiting).toBeGreaterThan(0);

  // Scroll the way a reader does, so every section's reveal can fire.
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += Math.floor(window.innerHeight / 2)) {
      window.scrollTo(0, y);
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  });

  // A reveal mark whose section never sets data-revealed stays unpainted for
  // good - the failure this pins, for every one of them.
  const stillHidden = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.hd-play-reveal'))
      .filter(el => getComputedStyle(el).visibility === 'hidden')
      .map(el => el.closest('section')?.id ?? el.closest('[id]')?.id ?? '?'),
  );
  expect(stillHidden).toEqual([]);

  await page.context().close();
});

test('each mark sits on its word: loops round it with room, lines under or through it', async ({
  visualPage,
  locale,
}) => {
  for (const width of [375, 1280]) {
    await visualPage.setViewportSize({ width, height: 900 });
    await open(visualPage, locale);

    const marks = await visualPage.evaluate(() =>
      Array.from(document.querySelectorAll('.hd-word')).map(word => {
        const svg = word.querySelector(':scope > svg')!;
        const w = word.getBoundingClientRect();
        const s = svg.getBoundingClientRect();
        const cs = getComputedStyle(word);
        return {
          kind: svg.getAttribute('data-mark'),
          text: word.textContent,
          em: parseFloat(cs.fontSize),
          margin: parseFloat(cs.marginInlineStart),
          mid: w.top + w.height / 2,
          word: { left: w.left, right: w.right },
          svg: { left: s.left, right: s.right, top: s.top, bottom: s.bottom },
        };
      }),
    );

    expect(marks.length).toBeGreaterThan(0);
    for (const m of marks) {
      const at = `${locale} @${width}: ${m.kind} (${m.text})`;
      if (m.kind === 'circle') {
        expect(m.svg.left, `${at} loop clears the word's start`).toBeLessThan(m.word.left);
        expect(m.svg.right, `${at} loop clears the word's end`).toBeGreaterThan(m.word.right);
        // The room that keeps the loop off the neighbouring words.
        expect(m.margin, `${at} breathing room`).toBeCloseTo(0.14 * m.em, 0);
      } else if (m.kind === 'underline') {
        expect(m.svg.top, `${at} sits below the middle of the word`).toBeGreaterThan(m.mid);
        expect(m.svg.top, `${at} stays within an em of it`).toBeLessThan(m.mid + m.em);
      } else if (m.kind === 'highlight') {
        expect(m.svg.top, `${at} reaches above the middle`).toBeLessThan(m.mid);
        expect(m.svg.bottom, `${at} reaches below the middle`).toBeGreaterThan(m.mid);
      }
    }
  }
});

test.describe('renders every mark drawn, with nothing to wait for', () => {
  const CASES: [string, BrowserContextOptions][] = [
    ['under reduced motion', { reducedMotion: 'reduce' }],
    ['with JavaScript off', { reducedMotion: 'no-preference', javaScriptEnabled: false }],
  ];

  for (const [name, options] of CASES) {
    test(name, async ({ browser, locale }) => {
      const page = await freshPage(browser, options);
      await open(page, locale, { hydrated: options.javaScriptEnabled !== false });

      // Checked before any scroll: no reveal has fired, and with JS off none
      // ever will. The marks must not depend on it.
      expect(await style(page, HERO_STROKE, 'animationName')).toBe('none');
      expect(await style(page, HIGHLIGHT, 'visibility')).toBe('visible');
      expect(await style(page, HIGHLIGHT_INK, 'animationName')).toBe('none');
      const hidden = await page.evaluate(
        () =>
          Array.from(document.querySelectorAll('[data-mark]')).filter(
            el => getComputedStyle(el).visibility === 'hidden',
          ).length,
      );
      expect(hidden).toBe(0);

      await page.context().close();
    });
  }
});

test('every note is written in the hand-drawn face, not the page face', async ({
  visualPage,
  locale,
}) => {
  await open(visualPage, locale);

  // An id-scoped rule in the FAQ (`#faq *`) once outranked .font-annotation,
  // and that note came out in Quicksand - in system-ui for Arabic.
  const faces = await visualPage.evaluate(() =>
    Array.from(document.querySelectorAll('[data-mark="note"] .font-annotation')).map(el => ({
      text: el.textContent,
      family: getComputedStyle(el).fontFamily,
    })),
  );

  expect(faces).toHaveLength(EXPECTED.note);
  for (const { text, family } of faces) {
    expect(family, `${locale}: "${text}"`).toMatch(/caveat/i);
  }
});

test('marks never take a click or a text selection', async ({ visualPage, locale }) => {
  await open(visualPage, locale);

  const offenders = await visualPage.evaluate(() =>
    Array.from(document.querySelectorAll('[data-mark]'))
      .filter(el => {
        const cs = getComputedStyle(el);
        return cs.pointerEvents !== 'none' || cs.userSelect !== 'none';
      })
      .map(el => el.getAttribute('data-mark')),
  );
  expect(offenders).toEqual([]);

  // Selecting the headline copies plain words: no stray characters from the mark.
  const headline = await visualPage.locator('#hero-heading').innerText();
  expect(headline).not.toMatch(/[<>[\]]/);
});
