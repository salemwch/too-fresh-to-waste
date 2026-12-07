---
status: done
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

- [x] Owner decisions (see Open questions): function region, `inlineCss`, GA
      consent model - done in code (audit 2026-12-07: answered 2026-10-19
      (`web-performance.md:173`, `:576-579`))
- [x] Next: per-page translation namespaces (finding 9) - done in code (audit
      2026-12-07: `apps/web/src/i18n/marketing-namespaces.ts`,
      `marketing-messages.test.tsx`)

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
- Bundle baseline refreshed 2026-12-07 (finding 20 commit). `check:bundle`
  failed on `/merchant/dashboard` (+26.9 KB) and `/merchant/offers` (+26.5 KB)
  against the baseline of `e19407fc` (2026-12-05). The finding 20 change touches
  only auth pages and `components/auth`, which no merchant route imports; the
  growth is the merchant features merged since (offer window F `13d4309a`, the
  surprise-bag fields `2ac189bc`, dynamic pricing `0fc507d5`). No dependency was
  added to `apps/web` or `packages/shared` since `e19407fc` (their
  `package.json` diff is two `test:unit` scripts), so the growth is the app's
  own feature code and the baseline is rewritten, not the code changed.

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

## Bundle budget and code splitting (2026-10-27, owner request)

Branch `perf/web-bundle`. Prompted by a list of five tools (Preact, React
Compiler, bundle analyzer, lazy loading, Size Limit, plus Server Components and
`optimizePackageImports`). Each was checked against this app first.

### Already in place, or rejected

- React Compiler: on (`reactCompiler: true`, `babel-plugin-react-compiler`
  1.0.0); its lint rules run (`react-hooks/set-state-in-effect`).
- `optimizePackageImports: ['lucide-react', 'framer-motion']`: on. Next 16.4.1
  already optimizes `lucide-react`, `date-fns`, `recharts` and `lodash-es` by
  default (`next/dist/server/config.js`), so only `framer-motion` needs listing.
- Preact: rejected. The App Router runs on React 19 Server Components and Server
  Actions, which `preact/compat` does not implement; Sentry, React Query and
  framer-motion depend on React internals. The gain is the React runtime alone.
- Sentry `bundleSizeOptimizations`: not proposed. Same mechanism as the
  `__SENTRY_DEBUG__` define rejected on 2026-10-19 (Turbopack does not
  tree-shake it). Sentry is ~91 KB compressed on every route; it stays until
  Turbopack or the SDK changes.

### Baseline (production build of `perf/web-bundle` = master 63fa0585)

Measured with Next's own analyzer
(`pnpm next analyze --output --snapshot before`, then `next analyze export`),
summed per route over client chunks that are not only in async groups.
Cross-checked against production: the home page loads 26 chunks, **1,232 KB
raw** served vs **1,230.5 KB** computed; real transfer 405 KB gzip. Budgets
therefore use raw bytes.

| Route group                        | Initial client JS, raw | Analyzer compressed |
| ---------------------------------- | ---------------------- | ------------------- |
| `/[locale]` (home)                 | 1,230 KB               | 499 KB              |
| `/[locale]/login`                  | 1,086 KB               | 439 KB              |
| marketing (`/blog`, `/dream`, ...) | 1,230-1,260 KB         | 499-512 KB          |
| `/[locale]/companies`              | 1,376 KB               | 565 KB              |
| `/[locale]/careers`                | 1,372 KB               | 543 KB              |
| admin (most pages)                 | 1,290-1,400 KB         | 506-568 KB          |
| `/[locale]/admin/dashboard`        | 1,728 KB               | 699 KB              |
| merchant (all 21 pages)            | 2,120-2,174 KB         | 862-883 KB          |

Heaviest packages on every route: `next` (react-dom included) ~220 KB, Sentry
~91 KB, axios ~25 KB, React Query ~13 KB (analyzer compressed sizes).

Field (Vercel Speed Insights, Hobby plan keeps 7 days): home LCP p75 4.46 s on
27 samples; every other route has 1-3 samples. An anecdote, not a baseline; lab
numbers stay the yardstick (Decisions above).

Lab, production (`https://toofreshtowaste.com/en/...`), Lighthouse 13.5.0
mobile, median of 3 (companies: 2, the third run failed):

| Page                 | Score | LCP    | TBT      | FCP    | JS transferred | Unused JS |
| -------------------- | ----- | ------ | -------- | ------ | -------------- | --------- |
| `/en`                | 63    | 3.62 s | 1,160 ms | 1.66 s | 534 KB         | 98 KB     |
| `/en/companies`      | 50    | 6.19 s | 955 ms   | 2.20 s | 564 KB         | 141 KB    |
| `/en/careers`        | 74    | 2.17 s | 1,221 ms | 1.43 s | 557 KB         | 147 KB    |
| `/en/mission-driven` | 76    | 2.11 s | 962 ms   | 1.37 s | 523 KB         | 122 KB    |

CLS is 0 on all four. TTFB is 66-146 ms except one home run at 341 ms (the run
whose LCP was best, so not the cause). TBT is the common weakness: script
evaluation is 2.3 s of main thread on home and 3.7 s on companies, a single
shared chunk accounting for 1.3-1.9 s of it.

### Findings

11. **One barrel import puts recharts on all 21 merchant pages.**
    `merchant-layout-shell.tsx` imports only `TrialStatusBanner`, from
    `@/components/dashboard/merchant` (index.ts), which also re-exports
    `trend-chart` (recharts, ~90 KB compressed) and the motion widgets. Merchant
    pages carry ~330 KB more than admin pages.
12. **axios on every page, anonymous ones included.** `AuthProvider` (root
    providers) imports `lib/api-client`, so the home page loads axios (~25 KB)
    although an anonymous visitor no longer calls the API (finding 5 fix).
13. **`/companies` loads framer-motion + motion-dom (~58 KB)** for in-view
    reveals and a count-up; the page is a client component.
14. **Charts load eagerly.** recharts is in the first load of the merchant
    dashboard/analytics and admin dashboard, though `TrendChartSkeleton` already
    exists for a loading state. 1 `next/dynamic` in the whole app.
15. **Nothing fails when a route grows.** Finding 11 is one import line; no
    budget would have caught it.
16. **`/companies` hides its LCP element until JavaScript runs.** The hero
    paragraph (`p.text-lg`, the LCP element) and the `h1` are `motion.*` with
    `initial={{ opacity: 0 }}`: the server HTML paints them invisible, and they
    appear only after hydration and the animation. Lighthouse: element render
    delay 5.5 s of the 6.2 s LCP, TTFB 0.6 s. Same root as finding 13.
17. **Home LCP is the hero `h1` with 1.2-3 s of render delay** after a 70 ms
    TTFB. Not hidden by an animation (no `initial` opacity); candidates are the
    heading web font swap repainting the text and main-thread contention (2.3 s
    of script evaluation). Unproven: measure before changing anything.
18. **All of zod on the reviews pages for two arrays.** `REVIEW_HIGHLIGHT_TAGS`
    and `REPORT_REASONS` lived in `shared/schemas/review.schemas.ts`, which
    builds zod schemas on load, so `/admin/reviews` and `/merchant/reviews`
    shipped ~122 KB of zod. Found while measuring `zod/mini` (Decisions). Fixed
    2026-10-27: `/admin/reviews` -110 KB raw; merchant pages ~-2 KB (they still
    load zod for the socket hook, which needs it).
19. **`/login` sends an empty page and paints its hero after hydration.**
    `LoginFormInner` called `useSearchParams()` and the page wrapped all of it
    in `<Suspense fallback={<LoginFallback />}>`. On a prerendered route that
    client-renders everything up to the boundary
    (`next/dist/docs/.../use-search-params.md`, "Prerendering"), so the server
    HTML was two empty panels: the hero image (the LCP element) was requested at
    5.4 s and the form could not be typed into before all JS ran. LCP 5.9 s on
    master and on this branch (Re-measure). Found by the re-measure. The
    `callbackUrl` check in the same code also let `/\evil.example` through (the
    browser reads it as `//evil.example`) and threw a `URIError` while rendering
    for a malformed escape.
20. **Five more public pages have the same shape** (not fixed here):
    `merchant-signup`, `verify-email`, `email-verified`, `accept-invitation`,
    `reset-password` each wrap the whole page in a Suspense around the component
    that reads the URL, so their server HTML is a spinner or a blank panel.
    Unlike login, most render content that depends on a URL token, so each needs
    its own split (static shell outside, token-dependent part inside). Admin and
    merchant pages that read the URL sit behind AuthGuard, which shows a
    skeleton until the session resolves, so prerendering their body would not
    reach the screen sooner.

### Tasks & Acceptance

- [x] Baseline: analyzer snapshot `before`, per-route table above, cross-checked
      against production bytes.
- [x] `pnpm --filter @foodwaste/web bundle:report`: the per-route report as a
      repo script (reads `next analyze export`), so every task below is measured
      the same way. `scripts/bundle-report.mjs` + its test (27 cases, 6 mutants
      killed); reproduces the baseline (home 1,230.5 KB). `--route` lists
      packages, `--save` / `--compare` give before vs after.
- [x] Finding 11, done 2026-10-27: barrel deleted, its 4 importers and 2 test
      mocks import the component files directly. Measured
      (`bundle:report     --compare`): 18 merchant routes -541 to -708 KB raw,
      dashboard -67, analytics -181; no other route moved. recharts now only on
      dashboard and analytics. Merchant pages 1,413-1,622 KB vs admin
      1,251-1,494 KB. The barrel carried more than recharts: the offers view and
      pricing panels reached every page through it.
- [x] Finding 14, done 2026-10-27: only the Recharts plot of each chart moved to
      its own module (`trend-chart-plot.tsx`, `admin-trend-chart-plot.tsx`)
      behind `next/dynamic` (`ssr: false`: `ResponsiveContainer` measures its
      box; these pages render behind the auth guard). The card, title, delta,
      empty, loading and error states stay in the original files and render at
      once; the plot fills the same fixed-height box, with a placeholder of that
      size meanwhile, so no shift. Consumers and their mocks unchanged.
      Measured: merchant dashboard -359 KB, analytics -359, admin dashboard -362
      (recharts + d3 now in an async group). New admin chart test (8, none
      existed): plot gets sorted points and the asked series (both mutants
      killed); merchant chart test waits for the plot with `findBy`. Lighthouse
      CLS check folds into the final re-measure task.
- [x] Finding 12, done 2026-10-27: two paths carried axios to the home page,
      found by walking the analyzer graph (`AuthProvider` -> `api-client`, and
      `RolloutMap` -> `use-public` -> `public.service` -> `api-client`). Both
      now import the shared client on first use (option (a) of the open
      question, extended to `public.service`; one client, same error shapes).
      Measured: 30 public routes -51.3 to -51.7 KB raw, axios unreachable from
      `/[locale]`; ~50 signed-in routes +0.6 to +1.8 KB (the chunk boundary).
      Login keeps axios: see Decisions. Auth contract suites 44/44; two dedupe
      tests now wait a tick before counting (the request leaves after the module
      loads), and dropping the dedupe still fails them.
- [x] Findings 13 + 16, done 2026-10-27: framer-motion off `/companies`. Hero
      entrance is the existing `rise` CSS animation under `motion-safe:` (§8.4
      keeps a hero load entrance; the framer one ignored reduced motion),
      count-up on a plain IntersectionObserver (counts at once where there is
      none, instead of crashing), card hover and form motion in CSS with the
      dialogs' and buttons' existing values, and the form's `sr-up` removed
      (§8.4: never on the hero, never on a control). Measured: -127 KB raw, no
      motion-dom/framer-motion in first load. Lighthouse 13.5 mobile, DevTools
      throttling, median of 3: LCP 2.13 s = FCP (new, local build) vs 7.27 s
      with FCP 2.68 s (old, production): the ~4.6 s after first paint is gone.
      Lighthouse still labels the 2.0 s before FCP "render delay"
      (render-blocking CSS + fonts, every page; finding 8), so the literal
      "under 1 s" was not met; LCP - FCP = 0 is. Its simulated (Lantern) LCP is
      4.9 s: it charges every script requested before LCP, observed LCP is 255
      ms = FCP unthrottled. Tests: server-HTML suite in a node environment (no
      hidden hero copy, no `sr-*` in the hero) + page suite (count-up,
      off-screen, French comma, no-observer, form success and error); 5 of 6
      mutants killed, the 6th equivalent for these figures. Visual baselines do
      not cover `/companies` (§19-E17), so unchecked.
- [x] Finding 17: identify the home LCP delay with a Performance trace (font
      swap vs main thread) before any change. Accept: the cause written here
      with the trace numbers, then a task for it. Cause (Lighthouse 13.5,
      DevTools throttling, local production build, 3 runs): LCP is the first
      paint (LCP = FCP = 2.12-2.14 s, TTFB 20 ms), so neither the font swap nor
      script delays it: no task longer than 20 ms runs before FCP except
      navigation (70 ms) and the first layout (180-255 ms). First paint waits
      for the 26 KB stylesheet, which ends at 1.76 s because it shares the
      connection with the two preloaded fonts (61 KB, requested at the same
      moment). Production shows the same shape: LCP = FCP 2.30-2.86 s, main CSS
      ends 1.94-2.45 s, fonts with it. The 2.3 s of script evaluation runs after
      first paint (TBT, not LCP).
- [x] Finding 17 fix: `preload: false` on Quicksand and Comfortaa. Same build, 3
      runs: main CSS ends 1.50 s (was 1.76), LCP 1.89-1.91 s (was 2.12-2.14),
      Speed Index 3.36 s (was 3.49-3.54); CLS 0.003 (was 0); fonts arrive
      2.5-3.0 s (was 1.8). The rest of the gap is the stylesheet itself;
      `inlineCss` was the lever and the owner declined it (2026-10-19).
      **Reverted the same day** (see Decisions): it cost ~400 ms of TBT. With
      the preloads back, `/fr` TBT 1348 ms vs master 1297, LCP 2.10 s vs 2.12.
- [x] Removed the redundant `lucide-react` entry from `optimizePackageImports`
      (2026-10-27). Measured in the same snapshot as finding 12: no route moved
      beyond the axios change.
- [x] Finding 15: `check:bundle` fails when a route's initial client JS (raw)
      grows more than 20 KB past its entry in `scripts/bundle-baseline.json` (88
      routes), or a route appears or disappears. `snapshot:bundle` rewrites the
      baseline after an intended change, like `spacing-baseline.json`. Gate row
      added to CLAUDE.md. Mutation: importing `trend-chart-plot` into
      `merchant-layout-shell` gave exit 1 with 20 GREW lines (+360.6 KB each);
      restored, clean run exit 0. CI wiring waits on the owner (open question).
- [x] Re-measure: analyzer report + Lighthouse 13.5 median of 3 on a local
      production build, before vs after, for `/fr`, `/fr/login`,
      `/fr/companies`, `/fr/merchant/offers` (logged in). Table under
      "Re-measure"; merchant offers by bytes only (needs a merchant session). It
      found the font preload regression (reverted) and finding 19.
- [x] Finding 19: only the URL notice reads `useSearchParams`, inside its own
      `<Suspense fallback={null}>`; `callbackUrl` is read on submit through
      `safeCallbackPath` (`new URL(raw, origin)`, same origin only). The built
      `/fr/login.html` holds the form, the email field and the hero preload.
      Lighthouse, 3 runs: score 57 -> 81, LCP 5.93 -> 2.03 s, TBT 609 ms (master
      609). Tests: `login/__tests__/page.ssr.test.tsx` (the old page fails 3 of
      4), `page.test.tsx` (every role, callback, refused callbacks, notice),
      `lib/__tests__/login-callback.test.ts` (the old regex fails 5 of 21).
- [x] Finding 20 (2026-12-07): each page has a `page.ssr.test.tsx` like login's
      (`useSearchParams` throws as in prerendering). `merchant-signup`: `?ref=`
      read on submit (`referralCodeFromUrl`), no Suspense left; the server HTML
      holds the hero + preload, the choice (or the email path's first step) and
      no client-render boundary (old page: 6 of 6 fail). Referral tests added to
      `google-signup` and `manual-business` (break the read: both fail).
      `verify-email`: layout and hero outside, only the outcome in
      `<Suspense fallback={<VerifyingState />}>`, the state every emailed link
      shows first (old page: 4 of 5 fail). `reset-password`: the page has no
      Suspense; `ResetLinkGate` alone reads the token, its fallback is the form
      itself, the token is read on submit; the form's state stays outside the
      boundary (old page: 4 of 5 fail). `email-verified` and
      `accept-invitation`: no change. Their fallbacks (dashboard skeleton, busy
      spinner) are already what the usual URL shows first, neither has a hero,
      and accept-invitation's chrome is the (card) Server Component layout;
      their SSR tests pin that (green from the start; a `null` fallback fails
      each). Trade-off: a URL with no token now paints the form / "verifying"
      until hydration, then the invalid state, where it used to paint empty
      panels.
- [x] `priority` on `next/image` is deprecated in Next 16 in favour of `preload`
      (`image.md`); 10 `<Image priority>` uses remain (login's hero changed
      here; "31" was a count of the word, corrected by the claims review).
      Mechanical; separate change. - done in code (audit 2026-12-07: no
      `<Image priority>` left in `apps/web/src` (`open-work-2026-11-12.md:132`))

### Decisions (2026-10-27)

- Budget tool: a script over `next analyze export` rather than `size-limit`.
  size-limit measures files or globs; in the App Router a route's first load is
  a set of hashed chunks shared between routes, and only Next's module graph
  knows which. The analyzer export is that graph, from Next itself, and matched
  production bytes within 0.2%.
- Budgets in raw bytes, not compressed: raw matched production exactly; the
  analyzer's compressed figure is an estimate (499 KB vs 405 KB gzip served).
- Finding 11: deleted the `dashboard/merchant` barrel instead of the planned
  lint rule against importing it. A barrel with no importers cannot leak, and
  Turbopack did not drop its unused re-exports (no `sideEffects` on the app
  package; marking the app side-effect free would also need every global CSS
  import listed, for a gain the deletion already gives). Regrowth is caught by
  the route budget (finding 15), not by a rule about one file.
- `zod/mini` rejected for the merchant socket hook, by measurement. Zod's docs
  recommend Mini for front-end bundles on slow mobile networks
  (https://zod.dev/packages/mini), so it was tried, both as `import { z }` and
  `import * as z`: merchant routes fell only 22 KB raw (zod 108 -> 86 KB),
  because Turbopack keeps whole modules and `v4/core/schemas.js` alone is 38 KB;
  and careers, admin drivers and both reviews pages grew 14-16 KB, loading both
  builds. A second Zod API for -1.5% is not worth it. The 51-case behaviour
  table written to pin the conversion stays
  (`use-merchant-orders-socket-schema.test.ts`).
- Finding 18: review constants moved to `constants/review.constants.ts`, not a
  `zod`-free copy in the web app: one source of truth for backend, mobile and
  web, and `@foodwaste/shared` keeps exporting the same names, so no importer
  changed. Guard: `constants/__tests__/no-validation-library.spec.ts` walks the
  relative-import graph from every `constants/` and `enums/` file (mutation:
  re-exporting a schema from a constant fails it, naming the path).
- Finding 12: login keeps axios in its first load. Its form's only job is to
  call the API; loading the client on submit would trade ~50 KB of first load
  for a slower sign-in on every attempt. The spec's acceptance named login; this
  narrows it, deliberately.
- Finding 12: the public calls load the shared client on demand rather than get
  a separate `fetch` client. A second client would duplicate base URL,
  credentials, locale header and timeout, and change the error shape the hooks
  read; on demand, axios still leaves the first load and arrives in parallel
  after hydration.
- Server Components only where bytes leave: the 2026-10-19 decision (component
  code ~1-2 KB per section, the tree still hydrates) still holds for `careers`
  and `mission-driven`; `/companies` qualifies because a library leaves with it.
- Finding 15: a per-route baseline with a 20 KB tolerance, not budgets per route
  group with ~5% headroom as planned. Groups differ by hundreds of KB between
  their own routes, so 5% of a merchant group is ~80 KB: it would have missed
  the 51 KB axios regression this work just removed. Per route, the smallest
  real regression found here (51 KB) fails, and a clean rebuild of the same tree
  passes. Same shape as `spacing-baseline.json`: an intended change rewrites the
  baseline in the same commit, so the diff shows which routes moved. Not in
  pre-push: it needs a production build (~4 min).
- Finding 17: drop the font preloads rather than keep one (Comfortaa, the `h1`
  face). LCP for text is the first paint whatever face it uses, so a preload
  only shortens the swap, and it costs the stylesheet bandwidth on every route
  of every locale; on `ar` the Latin faces are behind Noto in the stack and the
  preload was mostly unused. The swap is size-matched (`adjustFontFallback`),
  measured at CLS 0.003. Not measured: one preload kept, which would sit between
  the two results.
- An experiment run was discarded: a server left on port 3001 answered the "no
  preload" runs with the old build (both preloads still in its HTML), which
  showed fonts finishing before the CSS. Checked by grepping the served HTML for
  `as="font"` before each set of runs.
- Finding 17, reversed (2026-10-27): Quicksand and Comfortaa are preloaded
  again. The re-measure against a local build of master showed `/fr` TBT 1297 ->
  1704 ms and score 71 -> 70 for the 180 ms of LCP. The traces explain it: every
  web face that lands after first paint forces its own full-page layout (no
  preload: tasks of 232 and 128 ms at 2.67 s and 2.98 s, when the two faces
  landed); preloaded, both land with the stylesheet and are laid out in the
  first layout. LCP alone was the wrong measure for a change that moves work
  past first paint. The axios change (finding 12) was not the cause: the extra
  long tasks are all Layout, none is script.
- Correction to the finding 18 decision (claims review, 2026-10-27): "no
  importer changed" holds outside the package only. Inside it,
  `types/review.types.ts` now imports from `constants/review.constants` and
  `review.schemas.ts` imports the two constants it used to declare. The guard it
  names was also rewritten (see Review): a regex over the source missed
  side-effect imports and `require()`.
- Finding 19 extended to `/api/auth/silent-refresh`: it had the same
  leading-slash check, and there it is a server redirect, so
  `?redirect=%2F%09%2Fevil.example` sent a signed-in user to
  `https://evil.example/` (shown in Node on the master code; the new route tests
  fail 5 of 12 on it). Both now use `safeCallbackPath`. The backend's
  `sanitizeUrl` has a similar-looking check but allows any absolute http(s) URL
  by design (notification images and click actions), so it is a scheme guard,
  not a same-origin one, and was left alone.
- Reduced motion on the `/companies` hero fades instead of standing still:
  DESIGN.md §8.3 rule 3 says "reduce to opacity fades", which the first version
  cited while doing the opposite. `animate-fade` reuses the scroll reveal's
  `sr-fade` keyframe at `slow` (350 ms), so the site has one reduced-motion
  entrance.
- A failed chart chunk now stays inside its card (`ChartLoadBoundary`, Retry
  reloads like `ChunkErrorBoundary`) instead of replacing the dashboard with the
  route `error.tsx`, a path the split itself created. Text on
  `text-muted-foreground`, not `text-primary-500/65`: the admin card follows
  dark mode.
- `EnterpriseForm` labels are tied to their fields with `useId` (the form
  renders twice): they had no `htmlFor`, so assistive tech announced unnamed
  fields. Found while writing the field test the review asked for.

## Review (2026-10-27)

The four lenses of `.claude/rules/adversarial-review.md`, each its own agent,
over `63fa0585..HEAD`, then one fix wave.

- Edge cases: 10 paths. Fixed: `bundle-report.mjs` entry guard (now
  `import.meta.main`), strict `parseArgs`, mutually exclusive actions, unknown
  `--route`, strict export schema (meta required, unknown kinds and zero-byte
  routes throw), baseline and compare input validation, a second meta record
  (two exports in one file) refused, a byte order mark (PowerShell's UTF-8
  output) read rather than failing `JSON.parse`; the chart chunk boundary; the
  zod guard rewritten on the TypeScript AST and resolver.
- Deletions: none.
- Claims: 5 falsified, all corrected (route disappearance now fails the check;
  the `priority` count; the form comment; the reduced-motion fade; finding 18).
- Verification gaps: 11. Fixed: CLI tested end to end through `--records`;
  vacuous "no plot" assertions; `peak` across the seam; silent-refresh bypasses;
  form fields and payload; proactive refresh (tick, failure, sign-out, unmount);
  every `publicService` method; font preloads (recorded from the calls the
  layout makes) and the login hero preload. Not fixed: `check:bundle` in CI
  (owner question below); the socket status table (finding 21).
- Every fix was mutation-checked: the mutant fails its test, then the code was
  restored and the diff checked.

## Re-measure (2026-10-27)

Local production builds, same machine, Lighthouse 13.5, DevTools throttling (150
ms RTT, 1.6 Mbps, 4x CPU), median of 3. "Before" is master 63fa0585.

| Page            | Build  | Score | LCP    | FCP    | TBT     | SI     | CLS   |
| --------------- | ------ | ----- | ------ | ------ | ------- | ------ | ----- |
| `/fr`           | master | 71    | 2.12 s | 2.12 s | 1297 ms | 3.63 s | 0.001 |
| `/fr`           | branch | 71    | 2.10 s | 2.10 s | 1348 ms | 3.60 s | 0.001 |
| `/fr/login`     | master | 57    | 5.93 s | 1.82 s | 609 ms  | 5.81 s | 0     |
| `/fr/login`     | branch | 81    | 2.03 s | 2.03 s | 609 ms  | 3.39 s | 0     |
| `/fr/companies` | master | 49    | 7.90 s | 2.08 s | 1108 ms | 3.55 s | 0     |
| `/fr/companies` | branch | 75    | 2.18 s | 2.18 s | 935 ms  | 2.56 s | 0     |

The `/fr/login` branch row is after finding 19; before it the branch matched
master (score 55, LCP 5.92 s). The other branch rows are the build with the font
preloads restored.

`/fr/merchant/offers` needs a signed-in merchant and was measured by bytes only
(analyzer: -541 to -708 KB raw on the merchant routes, findings 11 and 14).

## Open questions

- Finding 12, non-blocking until that task: (a) load `api-client` with a dynamic
  import inside `AuthProvider` only when the session hint is set; (b) a `fetch`
  wrapper for the few public-page calls and axios only behind login. (a) is
  smaller and keeps one HTTP client; recommended.
- Owner: ship `experimental.inlineCss` or not (numbers above). Answered
  2026-10-19: skip.
- Owner: Vercel function region to `fra1`. Answered 2026-10-19: done by the
  owner in the dashboard.
- Owner, non-blocking: run `check:bundle` in CI's web unit job (~4-6 more
  minutes per web run) or keep it a local PR gate while minutes are short. The
  review showed why it matters: the lazy loads (auth provider, public service,
  chart plots) are invisible to Jest, because `jest.mock` intercepts static and
  dynamic imports alike, so only this check sees a lazy import turned static.
- Finding 21, not started: the merchant socket schema
  (`use-merchant-orders-socket.ts`) accepts 10 statuses and rejects
  `driver_assigned`, `out_for_delivery` and `delivered`, which `OrderStatus`
  has; the backend sends `order:status_updated` to the merchant
  (`websocket.service.ts` `sendOrderStatusUpdate`). Not verified: whether any
  backend path emits those three on that event. If one does, a merchant's
  delivery orders stop updating live. Next step: find the emitters, then derive
  the schema from the enum.
- Noticed, not started: Jest resolves `next/dynamic` to the Pages Router loader,
  which swallows a failed import and shows `loading` forever; the App Router
  loader (what production uses for `app/`) throws to the nearest boundary. The
  chart tests use the app loader explicitly; a `moduleNameMapper` in
  `jest.config.js` would make every suite test what production does.
- Noticed, not started: `.husky/pre-push` runs `turbo run test:unit`, and
  neither web nor shared has a `test:unit` script, so their tests never run on
  pre-push.
