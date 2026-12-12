import { test, expect, localePath, waitForHydration } from './fixtures';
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

/** Every mark the homepage renders, by kind, whether or not it is shown. */
// §19-E37 added the free-app note in the hero, and the Rewards jar with its
// underline and two notes. The ticket words in Section 4 are plain text, not marks.
// 2026-10-18: the hero's "yes, all of it" note has a phone twin (in flow, under
// the stat line), so 8; only one of the pair shows at any width.
const EXPECTED = {
  circle: 2,
  underline: 4,
  highlight: 1,
  spark: 2,
  note: 8,
  jar: 1,
  // §13.16 ink pieces: the audience split's two doors.
  icon: 2,
  // §13.14 ink palette (2026-10-21): section 2's sentence-ending underline
  // carries a dot for its full stop.
  'underline-dot': 1,
} as const;

test.beforeEach(({}, testInfo) => {
  const { viewport, theme } = testInfo.project.metadata as { viewport: string; theme: string };
  test.skip(viewport !== 'desktop' || theme !== 'light', 'runs once per locale');
});

async function open(page: Page, locale: string, { hydrated = true } = {}): Promise<void> {
  const response = await page.goto(localePath(locale, '/'));
  expect(response?.status()).toBe(200);
  // Layout no longer needs hydration (Section 4's styles are a CSS module, in
  // the server HTML), but every reveal observer does: a test that scrolls
  // before React takes over can pass a section whose observer is not yet
  // attached. With JS off there is nothing to wait for. Waited on directly:
  // `networkidle` never comes under the fixture's frozen clock.
  if (hydrated) await waitForHydration(page, '#how-to-use');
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

test('the hero shows its two notes at every width, clear of the hero copy', async ({
  visualPage,
  locale,
}) => {
  for (const width of WIDTHS) {
    await visualPage.setViewportSize({ width, height: 900 });
    await open(visualPage, locale);

    // "yes, all of it" (beside the label from sm, its phone twin in flow
    // below sm) and the free-app note: three rendered, two shown at any width
    // (owner decision 2026-10-18; until then phones showed none).
    const notes = visualPage.locator('#hero [data-mark="note"]');
    await expect(notes).toHaveCount(3);
    const visible = visualPage.locator('#hero [data-mark="note"]:visible');
    await expect(visible, `${locale} @${width}: notes shown`).toHaveCount(2);

    const report = await visualPage.evaluate(() => {
      const rect = (el: Element): Rect => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const hero = document.getElementById('hero');
      const heroRect = hero ? rect(hero) : null;
      const shown = Array.from(hero?.querySelectorAll('[data-mark="note"]') ?? []).filter(
        noteEl => noteEl.getBoundingClientRect().width > 0,
      );
      return shown.map(noteEl => {
        // The note's own anchor (the label it hangs off, or the button it
        // points at) is the one thing it may sit beside; everything else in
        // the hero copy is off limits: headline, paragraph, stat, bullets,
        // and both buttons.
        const anchor = noteEl.parentElement;
        const targets = Array.from(hero?.querySelectorAll('h1, p, ul, a, button') ?? []).filter(
          el => el !== anchor && !el.contains(noteEl) && !anchor?.contains(el),
        );
        const stat = anchor?.previousElementSibling;
        return {
          text: noteEl.textContent ?? '',
          note: rect(noteEl),
          hero: heroRect,
          others: [...targets, ...(stat && stat.tagName === 'SPAN' ? [stat] : [])].map(rect),
        };
      });
    });

    for (const { text, note, hero, others } of report) {
      for (const other of others) {
        expect(overlaps(note, other), `${locale} @${width}: "${text}" overlaps hero text`).toBe(
          false,
        );
      }
      // The hero clips its overflow, so a note past its edge would be cut off.
      expect(note.left, `${locale} @${width}: "${text}" left edge`).toBeGreaterThanOrEqual(
        (hero?.left ?? 0) - 1,
      );
      expect(note.right, `${locale} @${width}: "${text}" right edge`).toBeLessThanOrEqual(
        (hero?.right ?? 0) + 1,
      );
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
        // Marks take no space: a margin here would indent any line the word
        // opens and re-break the heading. The loop's own 0.12em overshoot
        // stays inside the word space instead.
        expect(m.margin, `${at} takes no room`).toBe(0);
        expect(m.word.left - m.svg.left, `${at} overshoot inside a word space`).toBeLessThan(
          0.2 * m.em,
        );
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

      if (options.javaScriptEnabled === false) {
        // Section 4's header and tickets wait for a scroll reveal, hidden
        // only under (scripting: enabled). With JS off they must just be
        // there. Opacity is not inherited, so it is read on each element the
        // reveal hides (the .sr-up wrappers), not on the heading inside one.
        const opacities = await page
          .locator('#how-to-use .sr-up')
          .evaluateAll(els => els.map(el => getComputedStyle(el).opacity));
        expect(opacities).toHaveLength(4);
        expect(opacities.every(o => o === '1')).toBe(true);
      }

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

/**
 * The rollout beyond the homepage (DESIGN.md §13.14 "Beyond the homepage"):
 * every marked page, the marks it must render, counted outside the layout's
 * own "Join local heroes" block so the numbers are the page's alone.
 */
// Ink pieces (§13.16) are counted too, so a lost or doubled icon shows up here.
type Counts = Partial<
  Record<
    | 'circle'
    | 'underline'
    | 'highlight'
    | 'note'
    | 'arrow'
    | 'icon'
    | 'tick'
    | 'strike'
    | 'print'
    | 'heart'
    | 'goal',
    number
  >
>;

const PAGES: { path: string | Record<'en' | 'fr' | 'ar', string>; marks: Counts }[] = [
  // The second circle is the saving on the first quick win (§19-E37). The note
  // and its arrow: the page's one CTA note, over the store buttons (§13.13,
  // 2026-10-21).
  {
    path: '/consumer',
    marks: { circle: 2, underline: 1, highlight: 1, icon: 6, note: 1, arrow: 1 },
  },
  // Round two (§19-E37): an underline on each page's key figure.
  { path: '/companies', marks: { circle: 1, underline: 2, highlight: 1 } },
  { path: '/esg', marks: { circle: 1, underline: 2, highlight: 1 } },
  // The second underline is the 172 kg in Why now (§19-E41). The note and its
  // arrow: the CTA note under the kit button (§13.13, 2026-10-21).
  {
    path: '/partners',
    marks: { underline: 2, highlight: 1, icon: 6, tick: 5, note: 1, arrow: 1 },
  },
  // No circle on the calculator heading: it introduces task UI (§13.14).
  // The note and its arrow: zero commission, above the closing sign-up (§19-E37).
  { path: '/marketplace-surprise-bag', marks: { underline: 2, note: 1, arrow: 1, icon: 5 } },
  { path: '/how-to-collect', marks: { circle: 1, underline: 1, strike: 1, tick: 27 } },
  { path: '/food-waste-facts', marks: { circle: 1, underline: 1, highlight: 1 } },
  // Rebuilt 2026-12-11 (§19-E57): the letter heading, the goals and the
  // partners each underline one phrase; the heart signs the thank-you, and
  // each goal card carries its drawing (§13.16).
  { path: '/humanity-mission', marks: { underline: 3, heart: 1, goal: 5 } },
  { path: '/mission-driven', marks: { circle: 1, underline: 1, highlight: 1 } },
  // The rollout map's note needs live zone data, which this suite does not
  // serve; rollout-map.test.tsx covers it.
  // The second circle is the close's Tunisie, and the icons head the winners (§19-E41).
  { path: '/dream', marks: { circle: 2, underline: 1, icon: 4 } },
  // The second circle rings the "we're hiring" sticker (§19-E37).
  { path: '/careers', marks: { circle: 2, underline: 1 } },
  { path: '/parcless-bag', marks: { circle: 1 } },
  // The hero rings the country; each city card carries its pin (§19-E41, §13.16).
  { path: '/locations', marks: { circle: 1, icon: 8 } },
  // The second circle rings the first neighbourhood (§19-E37).
  { path: '/locations/tunis', marks: { circle: 2 } },
  { path: '/blog', marks: { underline: 1, print: 1 } },
  {
    path: {
      en: '/blog/bakeries-reduce-food-waste',
      fr: '/blog/reduire-gaspillage-boulangerie',
      ar: '/blog/تقليل-الهدر-في-المخابز',
    },
    // The CTA's loop, and the post's key figure in the highlighter (§19-E37).
    marks: { circle: 1, highlight: 1 },
  },
];

const pathIn = (path: (typeof PAGES)[number]['path'], locale: 'en' | 'fr' | 'ar'): string =>
  typeof path === 'string' ? path : path[locale];

async function openPage(page: Page, locale: 'en' | 'fr' | 'ar', path: string): Promise<void> {
  const response = await page.goto(localePath(locale, path));
  expect(response?.status(), `${locale} ${path}`).toBe(200);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

// One test per page: a page is four loads, and fifteen pages in one test ran
// past the timeout and reported nothing about the pages it never reached.
for (const { path, marks } of PAGES) {
  const name = typeof path === 'string' ? path : '/blog/[slug]';

  test(`${name} renders its marks, inside the viewport, at every width`, async ({
    visualPage,
    locale,
  }) => {
    const at = pathIn(path, locale);
    for (const width of [320, 375, 768, 1280]) {
      await visualPage.setViewportSize({ width, height: 900 });
      await openPage(visualPage, locale, at);
      // A reveal mark below the fold has not revealed yet at load, and that is
      // correct. Bring each one into view, as a reader scrolling would, so the
      // check below finds only marks nothing will ever reveal.
      for (const mark of await visualPage.locator('.hd-play-reveal').all()) {
        await mark.scrollIntoViewIfNeeded();
      }

      const report = await visualPage.evaluate(() => {
        const own = Array.from(document.querySelectorAll('[data-mark]')).filter(
          el => !el.closest('section[aria-labelledby="heroes-cta-heading"]'),
        );
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          counts: own.reduce<Record<string, number>>((acc, el) => {
            const kind = el.getAttribute('data-mark') ?? '';
            acc[kind] = (acc[kind] ?? 0) + 1;
            return acc;
          }, {}),
          outside: own
            .map(el => ({ el, r: el.getBoundingClientRect() }))
            .filter(({ r }) => r.width > 0 && (r.left < -1 || r.right > window.innerWidth + 1))
            .map(
              ({ el, r }) =>
                `${el.getAttribute('data-mark')} ${Math.round(r.left)}..${Math.round(r.right)}`,
            ),
          // A reveal mark on a page with no reveal never paints (§13.14).
          neverRevealed: own.filter(
            el => el.classList.contains('hd-play-reveal') && !el.closest('[data-revealed="true"]'),
          ).length,
        };
      });

      // Soft: one page failing must not hide the state of the pages after it.
      const where = `${locale} ${at} @${width}`;
      expect.soft(report.counts, `${where}: marks`).toEqual(marks);
      expect
        .soft(report.scrollWidth, `${where}: no sideways scroll`)
        .toBeLessThanOrEqual(report.innerWidth);
      expect.soft(report.outside, `${where}: marks off the page`).toEqual([]);
      expect
        .soft(report.neverRevealed, `${where}: reveal marks with nothing to reveal them`)
        .toBe(0);
    }
  });
}

test('on every marked page, a loop goes round its word and a line sits on it', async ({
  visualPage,
  locale,
}) => {
  // Fifteen page loads: a budget that fits them, not the 30s default.
  test.setTimeout(180_000);
  await visualPage.setViewportSize({ width: 1280, height: 900 });
  for (const { path } of PAGES) {
    const at = pathIn(path, locale);
    await openPage(visualPage, locale, at);

    const marks = await visualPage.evaluate(() =>
      Array.from(document.querySelectorAll('.hd-word')).map(word => {
        const svg = word.querySelector(':scope > svg')!;
        const w = word.getBoundingClientRect();
        const s = svg.getBoundingClientRect();
        return {
          kind: svg.getAttribute('data-mark'),
          text: word.textContent,
          em: parseFloat(getComputedStyle(word).fontSize),
          mid: w.top + w.height / 2,
          word: { left: w.left, right: w.right },
          svg: { left: s.left, right: s.right, top: s.top, bottom: s.bottom },
        };
      }),
    );

    // A page with no marks at all would otherwise pass every check below.
    expect.soft(marks.length, `${locale} ${at}: has word marks`).toBeGreaterThan(0);
    for (const m of marks) {
      const where = `${locale} ${at}: ${m.kind} (${m.text})`;
      if (m.kind === 'circle') {
        expect.soft(m.svg.left, `${where} loop clears the start`).toBeLessThan(m.word.left);
        expect.soft(m.svg.right, `${where} loop clears the end`).toBeGreaterThan(m.word.right);
      } else if (m.kind === 'underline') {
        expect.soft(m.svg.top, `${where} under the middle`).toBeGreaterThan(m.mid);
        expect.soft(m.svg.top, `${where} within an em`).toBeLessThan(m.mid + m.em);
      } else if (m.kind === 'highlight') {
        expect.soft(m.svg.top, `${where} above the middle`).toBeLessThan(m.mid);
        expect.soft(m.svg.bottom, `${where} below the middle`).toBeGreaterThan(m.mid);
      }
    }
  }
});

/**
 * Measured, not assumed: the ink each mark actually renders in against the
 * ground actually behind it (WCAG 2.1, the formula contrast.spec.ts uses).
 * Marks are non-text graphics, so 3:1 (1.4.11). A highlighted word is text on
 * the pink, so 4.5:1. This is what catches a green mark placed on a dark
 * section, or a page rule that repaints the highlighted word.
 *
 * Except the §13.14 ink palette (owner decision 2026-10-21): a word mark in
 * `ink-aqua`, `ink-sky` or `ink-blue` sits behind its letters as decoration
 * and is accepted below 3:1, on light grounds only. For those the test checks
 * what that decision rests on instead: the ground is light (the dark teal
 * keeps gold and cream), and the ink holds the lowest ratio DESIGN.md
 * measured for it (aqua on cream, 1.64).
 */
test('every mark clears contrast against the ground it is actually on', async ({
  visualPage,
  locale,
}) => {
  // Sixteen page loads: a budget that fits them, not the 30s default.
  test.setTimeout(180_000);
  await visualPage.setViewportSize({ width: 1280, height: 900 });
  for (const { path } of [{ path: '/' }, ...PAGES]) {
    const at = pathIn(path, locale);
    // Measured as soon as the page loads, without waiting for hydration.
    // Section 4's teal ground used to arrive only with hydration (styled-jsx),
    // and its gold heading measured 2.42 on white until then; as a CSS module
    // the ground is in the server HTML.
    await openPage(visualPage, locale, at);

    const pairs = await visualPage.evaluate(() => {
      const rgb = (css: string): number[] | null => {
        const m = css.match(/[\d.]+/g);
        if (!m || (m.length === 4 && Number(m[3]) === 0)) return null;
        return m.slice(0, 3).map(Number);
      };
      /** A colour with its alpha, or null when fully transparent. */
      const rgba = (css: string): number[] | null => {
        const m = css.match(/[\d.]+/g);
        if (!m) return null;
        const alpha = m.length === 4 ? Number(m[3]) : 1;
        return alpha === 0 ? null : [...m.slice(0, 3).map(Number), alpha];
      };
      const lum = ([r = 0, g = 0, b = 0]: number[]) => {
        const ch = (c: number) => {
          const v = c / 255;
          return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
      };
      const ratio = (a: number[], b: number[]) => {
        const [x, y] = [lum(a), lum(b)];
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
      };
      // The ground actually painted behind an element: translucent layers
      // (a card's bg-white/10) blended over the first opaque one below them.
      // Reading the first colour and dropping its alpha measured a card on the
      // teal as solid white. A gradient or image in the way makes the ground
      // unknowable from styles, so it is reported, not guessed.
      const groundOf = (el: Element): number[] | 'image' => {
        const layers: number[][] = [];
        let base: number[] = [255, 255, 255];
        for (let a: Element | null = el; a; a = a.parentElement) {
          const cs = getComputedStyle(a);
          if (cs.backgroundImage !== 'none') return 'image';
          const c = rgba(cs.backgroundColor);
          if (!c) continue;
          if ((c[3] ?? 1) >= 1) {
            base = c.slice(0, 3);
            break;
          }
          layers.push(c);
        }
        // Paint from the bottom up: the nearest layer was found first.
        return layers
          .reverse()
          .reduce(
            (below, [r = 0, g = 0, b = 0, alpha = 1]) => [
              r * alpha + (below[0] ?? 0) * (1 - alpha),
              g * alpha + (below[1] ?? 0) * (1 - alpha),
              b * alpha + (below[2] ?? 0) * (1 - alpha),
            ],
            base,
          );
      };

      return Array.from(document.querySelectorAll('svg[data-mark]')).flatMap(svg => {
        const kind = svg.getAttribute('data-mark');
        const word = svg.closest('.hd-word');
        const label = `${kind} (${word?.textContent ?? ''})`;
        if (kind === 'highlight') {
          const ink = rgb(getComputedStyle(word ?? svg).color);
          const pink = rgb(getComputedStyle(svg).color);
          return ink && pink ? [{ label: `${label} text`, min: 4.5, value: ratio(ink, pink) }] : [];
        }
        const ink = rgb(getComputedStyle(svg).color);
        const ground = groundOf(svg.parentElement ?? svg);
        if (!ink) return [];
        if (ground === 'image') {
          return [{ label: `${label} (over an image or gradient, unmeasured)`, min: 0, value: 0 }];
        }
        const inkPalette = ['text-ink-aqua', 'text-ink-sky', 'text-ink-blue'].some(token =>
          svg.classList.contains(token),
        );
        return inkPalette
          ? [
              { label: `${label} ink on a light ground`, min: 0.7, value: lum(ground) },
              { label: `${label} ink`, min: 1.6, value: ratio(ink, ground) },
            ]
          : [{ label, min: 3, value: ratio(ink, ground) }];
      });
    });

    for (const { label, min, value } of pairs) {
      expect.soft(value, `${locale} ${at}: ${label}`).toBeGreaterThanOrEqual(min);
    }
  }
});
