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
- [x] ~~The four scroll-reveal home sections render on the server~~ - dropped,
      see Decisions; InfiniteMarquee converted
- [x] No session check for a visitor without a session cookie (finding 5):
      edge-kept `fw_has_session` hint, verified in Chromium on a production
      build (anonymous: 0 auth requests; session cookie: hint set, check sent)
- [x] Re-measure every page against the local baseline, median of 3:

      | Route                 | Score   | LCP s       | TBT ms     | Hydration done s |
      | --------------------- | ------- | ----------- | ---------- | ---------------- |
      | `/fr`                 | 62 → 68 | 6.34 → 5.97 | 494 → 368  | 7.29 → 5.89      |
      | `/fr/login`           | 60 → 73 | 6.10 → 5.07 | 698 → 350  | 5.84 → 4.67      |
      | `/fr/blog`            | 66 → 71 | 5.88 → 4.96 | 462 → 416  | 6.95 → 5.30      |
      | `/fr/locations/tunis` | 67 → 75 | 4.33 → 4.40 | 720 → 366  |                  |
      | `/fr/food-waste-facts`| 66 → 71 | 4.56 → 4.61 | 596 → 452  |                  |

- [ ] Owner decisions (see Open questions): function region, `inlineCss`, GA
      consent model
- [ ] Next: per-page translation namespaces (finding 9)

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
- Dropped: turning the four scroll-reveal home sections into server components.
  A server component's tree still travels in the RSC payload and React still
  hydrates every DOM node it produced; only the ~1-2 KB of component code per
  section would go, against a larger payload. Not worth a global observer and
  rewritten tests.
- Cache warming after a deploy (finding 6) rejected as built: a CI runner warms
  its own (US) edge, not Paris, where Tunisian visitors land. The lever is the
  origin a MISS fetches from: functions run in `iad1` (Washington) while the API
  (Render) is in Frankfurt and Sentry ingest is `de.sentry.io`.
- Not shipped by default: `experimental.inlineCss`. Isolated on the same code:
  FCP -150 to -305 ms on 4 of 5 pages, LCP -277 to -577 ms on 3, +66/+106 ms on
  2; cost +55 KB gz of HTML on every page (styles are inlined and duplicated in
  the RSC payload) and an experimental flag. Owner's call.

## Findings added during the work

9. Translations are 20 KB gz of the home page's 33 KB gz RSC payload: every
   marketing page carries all 31 marketing namespaces (careers, missionDriven,
   foodWasteFacts... on the homepage). Per-page namespaces would cut ~10-15 KB
   gz from every marketing page's HTML. A refactor across ~10 pages whose
   registration guards (heroes-registration.test.tsx, registration-chains) pin
   the layout list today. Done, measured -20.6 KB: see below.
10. Local production builds reported to Sentry as `production` (fixed).

## Per-route translations (2026-10-20, owner request)

Every marketing page received all 35 marketing namespaces. A walk of each
route's client import graph (src/test-support/client-namespaces.ts) showed
client code reads 1 to 7 of them; the rest (hero, marquee, common, contact,
foodWasteFacts...) are read only by server components, which translate on the
server and never needed them in the payload.

Now: the (marketing) layout's provider wraps only its own components (HeroesCta,
Footer, AppLaunchModal); each route wraps its content in `ClientMessages` with
its entry in `MARKETING_ROUTE_NAMESPACES`, the three client pages in their
server layout (with `setRequestLocale`, so they stay static).
`marketing-messages.test.tsx` re-walks every route and fails on a missing
namespace, an extra one, a missing wrapper, an orphan entry or a new overlap
with the layout; mutation-checked (a new `useTranslations` in Header fails 20
routes).

Measured on production builds, 38 routes (19 fr + 19 ar), before -> after: HTML
-20.6 KB gz per route on average (-47%; `/fr` 54.5 -> 35.2, `/fr/contact` 37.2
-> 16.0), translation messages 21.8 -> 1.8-5.5 KB gz, JS -0.3 KB gz. Rendering
mode of every route unchanged in the build output; 0 MISSING_MESSAGE in the
build; 60 pages (en/fr/ar) hydrated in Chromium with no raw keys, no i18n or
hydration console errors, `dir=rtl` on every Arabic page (the scan self-checks
that its pattern catches fallback text).

Lighthouse (both tasks, vs the run before them): total bytes -170 to -190 KB per
page, mostly gtag.js no longer loading for a visitor without consent; `/fr` FCP
-145 ms, LCP -584 ms; other pages' timings within run-to-run noise.

Decisions:

- One provider per subtree, never nested over the same components: next-intl
  providers replace rather than merge
  (`messages === undefined ? prevContext.messages : messages`), so a page
  provider inside the layout's would have to repeat what the layout sends.
- Accepted overlap: `section2` on `/` only (354 B gz). StoreButtons reads it in
  both the layout's footer and the homepage's Section2; restructuring the layout
  around one component is not worth it. Pinned as `KNOWN_OVERLAP`.
- A computed registry checked by a test, not a generated file: the list stays
  readable in review, and the test is what keeps it true.

## Analytics consent (2026-10-19, owner request)

GA is now consent-first (basic/blocking consent): no Google script, request, DNS
prefetch or dataLayer entry before the visitor presses Accept. A first visit, a
missing, invalid or unreadable stored value, or Decline all keep it off;
ignoring the banner records nothing. Choice stays in `localStorage`
`cookie-consent` (the existing key, so earlier choices hold); a choice that
cannot be stored holds for that page only. "Cookie settings" (footer, and the
cookie policy's "How to Manage Cookies" section) reopens the banner; Decline
there withdraws: `ga-disable-<id>`, `consent update` denied, `_ga*` cookies
deleted. Consent Mode defaults (ads denied) are queued before `js`/`config`.

Verified: unit/component suites (store, loader, component, banner, messages;
mutation-checked) and `tests/visual/analytics-consent.spec.ts` in Chromium on a
production build, recording every Google request (beacons answered locally).

Decisions:

- Own loader (`lib/google-analytics.ts`) rather than `next/script`: a consent
  withdrawal needs an explicit stop, and idempotence has to hold across consent
  changes, not only across renders.
- `window.gtag = function ...` instead of Google's `function gtag(){}`: same
  behaviour, but a plain property (a declaration is an undeletable global).
- Rejected: dismiss-to-accept or a close button on a first visit. Close ("Keep
  my choice") exists only once a choice is on record.

Needs legal review (not claimed compliant): the banner text ("We use cookies to
keep things fresh...") does not say what Accept turns on; the policy's "All data
is anonymised" claim; whether consent is required, and for whom (GDPR for EU
visitors, Tunisian law 2004-63); Vercel Web Analytics and Speed Insights, which
load without consent (cookieless, first-party).

## Open questions

- Owner: ship `experimental.inlineCss` or not (numbers above). Answered
  2026-10-19: skip.
- Owner: Vercel function region to `fra1`. Answered 2026-10-19: done by the
  owner in the dashboard.
