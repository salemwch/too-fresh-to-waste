---
status: in-progress
scope: web
gate:
  pnpm --filter @foodwaste/web type-check && pnpm --filter @foodwaste/web test
  && pnpm --filter @foodwaste/web build
---

## Intent

Make the public web app measurably faster for real visitors, mobile first. Every
change is chosen from a measurement and re-measured after; nothing is optimised
on a hunch.

## Baseline (2026-10-19)

**Lab, production, Lighthouse 13.5 mobile (simulated 4x CPU, slow 4G):**

| Route                  | Score | LCP   | TBT      |
| ---------------------- | ----- | ----- | -------- |
| `/fr`                  | 80    | 2.3 s | 630 ms   |
| `/fr/login`            | 74    | 4.2 s | 380 ms   |
| `/fr/blog`             | 59    | 6.3 s | 760 ms   |
| `/fr/locations/tunis`  | 73    | 2.7 s | 480 ms   |
| `/fr/food-waste-facts` | 44    | 7.4 s | 1,070 ms |
| `/fr/consumer`         | 59    | 9.0 s | 320 ms   |

**Field, Sentry pageload p75, 30 days** (10% sampled; a row of "20" is 2 visits,
so small rows are anecdotes): LCP under 1.1 s on every route except `/login`
(1.4 s). CLS: `/consumer` 0.20, `/careers` 0.12 (> 0.1 is poor).

Server time is not the problem: pages are prerendered and served from the Paris
edge (`X-Vercel-Cache: HIT`, ~100 ms after TLS). The cost is in the browser.

## Findings

1. One chunk (react-dom + the whole Sentry SDK, 156 KB gz) takes 1.1-1.3 s of
   main thread on a throttled phone. Session Replay is bundled and started on
   every page view (`replaysOnErrorSampleRate: 1.0` keeps it recording in buffer
   mode for everyone). Removing it measured -40 KB and -250-450 ms JS.
2. `/images/PickUpToday.svg` is a 1.2 MB SVG wrapping two base64 PNGs, served
   unoptimised as the `/consumer` LCP image. `<Image>` declares 520x480 while
   the SVG is 500x1000, so its box resizes on load: the `/consumer` CLS.
3. Five home sections are client components that use only `useTranslations`
   (AudienceSplit, Section2, Section3Animated, Section4, InfiniteMarquee). They
   hydrate for nothing.
4. GA (`gtag.js`, 150 KB) loads `afterInteractive`, 100-230 ms blocking.
5. Every anonymous page view sends `GET /auth/me` (401) then
   `POST /auth/refresh` (400) through the Vercel proxy to Render.
6. Each deploy empties the edge cache; first visitor per page per region waits
   1-6 s (`X-Vercel-Cache: MISS`). Blog posts measured 1.0-6.1 s.
7. Login LCP is a photo under an 85% opaque overlay, served at quality 85.
8. Render-blocking CSS: 3 files, ~33 KB, Lighthouse estimates ~1 s.

## Tasks & Acceptance

- [x] PickUpToday as an optimised raster with its true ratio: `/consumer` CLS
      0.168 -> 0.000, LCP image 843 KB -> 29 KB (mobile AVIF), desktop score 89
      -> 98
- [x] Session Replay loaded after the page is idle, error replays kept: rrweb
      (370 KB raw) is in its own async chunk; no first-load chunk holds replay
      code. Hydration long tasks moved ~1.1 s earlier on `/fr`
- [x] GA loaded after load (`lazyOnload`), consent/DNT rules unchanged,
      `@next/third-parties` removed
- [x] `"sideEffects": false` on `@foodwaste/shared` and `@foodwaste/ui`: zod and
      the unused UI components leave every page; first-load JS -45 to -55 KB gz
      (home 452 -> 407, login 417 -> 362)
- [x] Login, verify-email and merchant-signup hero at quality 50
- [x] Browser Sentry files localhost builds under `local`
- [ ] The four scroll-reveal home sections render on the server (one page-level
      observer instead of a hook each); InfiniteMarquee done
- [ ] Re-measure every page against the local baseline, median of 3
- [ ] Batch 2, each needing its own decision: skip `/auth/me` for visitors with
      no session (finding 5), post-deploy cache warming (6),
      `experimental.inlineCss` (8), per-page translation namespaces

## Decisions

- Measure locally with a production build (`next start`) and Lighthouse 13.5,
  median of 3 runs. Lighthouse 12.8 fails with `NO_NAVSTART` on the installed
  Chrome. Local absolute numbers are slower than production (no CDN/Brotli);
  only before/after deltas are compared.
- Local builds blank `SENTRY_AUTH_TOKEN`/`SENTRY_ORG`/`SENTRY_PROJECT` so
  nothing is uploaded to Sentry.
- Lab TBT is not the yardstick for deferral. Lighthouse counts long tasks up to
  "fully quiet", so a script moved after load still lands in its window: batch 1
  moved hydration 1.1 s earlier and TBT did not fall. Judge deferral by when
  hydration's long tasks happen; judge byte cuts by first-load KB.
- Rejected: `compiler.define: { __SENTRY_DEBUG__: false }`. The flag is
  replaced, but the SDK reads it as `module.DEBUG_BUILD` at 93 sites, which
  Turbopack does not inline across modules, so nothing was dropped (first-load
  unchanged at 407 KB). Sentry documents Turbopack tree-shaking as unsupported.
- Replay deferred, not removed: 30 days held only 2 web replays with errors
  (admin settings, merchant dashboard), but the cost is now off the critical
  path, so there is nothing to trade.

## Open questions

- Non-blocking: GA loads unless the visitor clicks Decline (opt-out). That is a
  consent/legal decision for the owner, not a performance one.
