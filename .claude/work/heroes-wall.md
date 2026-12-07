---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/backend
  test && pnpm --filter @foodwaste/backend test:db && pnpm --filter
  @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile test && pnpm
  --filter @foodwaste/web type-check && pnpm --filter @foodwaste/web test &&
  pnpm --filter @foodwaste/web check:design
---

## Intent

A public Heroes Wall at `/heroes`: the people who rescue food, celebrated by
name, city and bags saved, so the community sees itself and a visitor sees
neighbours doing it. Only people who chose to be there appear. This closes
decision 6 of `audit-remaining-2026-10-14.md` ("Heroes Wall stays deferred") by
building the three things it named: an explicit opt-in that is off by default, a
public endpoint that exposes no id or contact data, and a removal path. The
`HeroesCta` link stops pointing at `/partners`.

Visual reference: the owner's mockup (2026-10-15, "Impact Community
Dashboard.png"). Its navigation header is not reproduced; the page keeps the
site `Header`. Its content is: a teal hero (handwritten eyebrow, headline with
the gold accent phrase, a tilted print of one hero, three totals), a filter row,
a grid of ranked hero cards (photo, name, city, bags, CO2), and a closing
invitation.

## Domain

- **Actors.** A consumer (opts in or out from the app). An anonymous visitor
  (reads the wall). Admins and moderators (no new power in this change; see Open
  questions).
- **Consent is two switches, both off by default** (owner, 2026-10-15: "add in
  the profile of users in the app so they can enable their photos and names").
  `optedIn` puts first name + last initial, city and bags on the wall.
  `showPhoto` adds the profile photo and can only be on while `optedIn` is.
- **State machine** (`heroWall` on the loyalty account):
  - `off` -> `on, no photo` (main switch, after a confirmation that names what
    becomes public and that anyone on the web can see it)
  - `on, no photo` <-> `on, photo` (photo switch)
  - `on, *` -> `off` (main switch, no confirmation; also clears `showPhoto`)
  - forbidden: `off` with `showPhoto: true`. The backend normalises it away, the
    app never sends it.
- **Who appears**: `heroWall.optedIn`, loyalty `isActive`,
  `totalBagsSaved >= 1`, user `status === ACTIVE`, user `role === consumer`,
  non-empty first name. Suspended, blocked, deleted and anonymised accounts drop
  out at the next recompute (at most 5 minutes) without touching their consent.
- **What a visitor sees per hero**: display name (`"Yassine B."`; first name
  only when there is no last name), photo or monogram, city (where most of their
  fulfilled orders were collected, from the shop's address, never the address),
  bags saved, CO2 avoided and rank. The date they joined the wall is sent and
  orders the "Newest" tab; it is not displayed. Never: ids, email, phone, full
  last name, home address, points, tier.
- **Removal**: the main switch in the app. Takes effect on the next request: the
  opt-out deletes the shared cache entry.
- **Edge cases**: two people with the same display name (both shown; keys do not
  come from names); a hero with orders only at deleted shops (city null); a
  photo URL that is not https (dropped); more heroes than the cap (the wall
  shows the top 100 by bags and says how many there are in total); opt in, out
  and in again (heroSince restarts, which is honest: it is when they last chose
  to be shown).

## Contract

### Backend (`apps/food-waste-backend`)

Loyalty account, new embedded consent (defaults so existing documents hydrate as
off; no migration needed because absent means off):

```ts
heroWall: {
  optedIn: boolean; /*false*/
  showPhoto: boolean; /*false*/
  optedInAt: Date | null;
  updatedAt: Date | null;
}
```

Index: `{ 'heroWall.optedIn': 1, totalBagsSaved: -1 }`, partial on
`heroWall.optedIn: true`.

`PATCH /api/v1/loyalty/hero-wall` (authenticated consumer), body
`{ optedIn: boolean, showPhoto: boolean }`, returns
`data: { optedIn, showPhoto, optedInAt }`. `GET /loyalty/account` carries
`heroWall` as part of the account.

`GET /api/v1/heroes` (public, no auth), cached 5 minutes as one shared entry,
deleted on every consent change:

```ts
data: {
  heroes: Array<{
    rank: number; // 1-based, by bagsSaved desc then heroSince asc
    displayName: string;
    photoUrl: string | null; // https only, profileImage > avatar, only when showPhoto
    city: string | null;
    bagsSaved: number;
    carbonAvoidedKg: number; // round(bags * BAG_IMPACT.avgKgPerBag * carbonPerKg)
    heroSince: string; // YYYY-MM-DD
  }>; // at most 100
  total: number; // every eligible hero, may exceed heroes.length
}
```

### Mobile (`apps/mobile`)

The Profile screen's Privacy card gets a "Heroes Wall" section (the separate
Privacy screen is unreachable in the app, see Decisions): main switch, photo
switch (visible only when the main one is on), a line saying exactly what is
shown and that anyone on the web can see it, and a link to the wall on the site
in the app's language. Optimistic toggle with rollback and a translated error.

### Web (`apps/web`)

`/[locale]/heroes` marketing page on `GET /heroes` + `GET /public/impact`, with
loading, empty ("nothing yet": invitation), filtered-empty ("nothing matched")
and error states. Metadata in three locales, sitemap entry, `HEROES_WALL_HREF`
-> `/heroes`, namespace in `MARKETING_NAMESPACES`.

## Constraints

- `DESIGN.md` binding: tokens only, §13.13/§13.14 marks (at most three in the
  page's own content), §3.4 roles, §9 rhythm, §18 self-review.
- The annotation face is for annotation only: names, labels and stats stay in
  the product faces.
- Copy in en / fr / ar in the same commit, mobile and web.
- Nothing about a person reaches `PublicController` (its contract is counts, not
  rows); the wall has its own controller.
- No em dash anywhere.

## Tasks & Acceptance

- [x] Backend: schema + index, PATCH, public GET, cache invalidation. Real
      MongoDB integration spec covering every eligibility rule, the exact key
      set of a public hero (no id), opt-out normalisation and cache deletion. -
      done in code (audit 2026-12-07:
      `apps/food-waste-backend/src/loyalty/hero-wall.controller.ts`,
      `services/hero-wall.service.ts`,
      `__tests__/hero-wall.integration.spec.ts`)
- [x] Mobile: Privacy section, hook, service, i18n x3, tests for default off,
      confirm-before-on, photo switch hidden while off, off clears photo,
      rollback on error. - done in code (audit 2026-12-07:
      `apps/mobile/src/features/profile/components/HeroWallSettings.tsx`,
      `features/leaderboard/hooks/useHeroWallConsent.ts`)
- [x] Web: page, hooks, service, types, i18n x3, metadata, sitemap, CTA link,
      tests (states, filters, RTL render), design self-review. - done in code
      (audit 2026-12-07: `apps/web/src/app/[locale]/(marketing)/heroes/page.tsx`
      and its `__tests__`)
- [x] Owner sees the page (screenshots, en / fr / ar, phone and desktop) before
      anything is pushed. - moved to docs/owner-checklist.md (2026-12-07)
- [x] Gate green; adversarial review (four lenses) on the whole diff. - done in
      code (audit 2026-12-07: `.claude/work/heroes-wall.md:304` lenses ran
      2026-10-15)

## Decisions

- **2026-10-15 - full opt-in chain, built now.** Owner chose it over "backend
  - web now, mobile later", "web with aggregate stats only" and "design preview
    only". A wall nobody can join is half a chain.
- **2026-10-15 - two switches, not one.** Owner asked for photos and names to be
  enabled from the profile. The photo is the most identifying item, so it gets
  its own consent; someone can be on the wall without their face.
- **2026-10-15 - city comes from the shops, not from the user.** The most
  frequent shop city among their fulfilled orders. Says where they rescue food,
  is more meaningful on a food-waste wall, and never publishes where a person
  lives. Rejected: `user.address.city` (a home address field).
- **2026-10-15 - `totalBagsSaved` only.** DESIGN.md §16: bags and orders are
  different numbers and are never labelled interchangeably, so the legacy
  `|| totalOrdersCount` fallback is not used on a public figure. The counter is
  backfilled the first time the app loads the account, which every opted-in user
  has done.
- **2026-10-15 - one capped list, not pagination.** Up to 100 heroes, `total`
  alongside. At launch scale the cap is far away; when `total` approaches it,
  paginate. Sorting by newest and filtering by city happen in the page over the
  list it has.
- **2026-10-15 - own controller at `/heroes`.** `PublicController` documents
  that it never returns rows about people; the wall does, so it lives beside the
  data in the loyalty module instead of weakening that contract.

- **2026-10-15 - hand-drawn heart drawn in-house, not downloaded.** Owner said
  to download hearts, icons or anything the hand-drawn look needs. Icons were
  already there (`lucide-react`). Clip-art hearts would not match the existing
  §13.14 strokes and carry licence risk, so `InkHeart` was drawn as a new
  primitive in the same pen and governed in DESIGN.md §13.14. The mockup's leaf
  sprig was left out: §1.1 bans stock leaf iconography. Downloaded portraits
  were used for the owner's preview screenshots only, in the session scratch
  folder, never committed.
- **2026-10-15 - `HeroesCta` hides itself on `/heroes`.** The layout draws it on
  every marketing page; on the wall it would only link to itself. It became a
  client component (`usePathname`) rather than moving it out of the layout.
- **2026-10-15 - Google photos allowed through `next/image`.** Google sign-in
  stores the Google photo as `profileImage` on `lh3.googleusercontent.com`.
  `*.googleusercontent.com` joined `images.remotePatterns` (the CSP `img-src`
  already allowed it). Any other host renders the initial; `isOptimisablePhoto`
  mirrors the patterns and is tested against look-alike hosts.
- **2026-10-15 - `/heroes` is in `FULLY_TRANSLATED_ROUTES`.** Without it the fr
  and ar pages would carry `noindex`; `translated-routes.test.ts` caught the
  omission.
- **2026-10-15 - mobile confirmation uses `Alert.alert`, not `showAlert`.**
  Deviation from the brief, for a reason found while building it:
  `utils/alert.ts` in production shows a toast and runs the first non-cancel
  button after 4 seconds, which here would publish someone's name without their
  answer.

- **2026-10-15 - rebuilt to the owner's mockup.** After the first preview the
  owner asked for the mockup detail by detail ("each detail matters"): curved
  hero edge, heart after "Merci à eux !", "Merci à tous !" with swoosh and
  heart, four pill tabs (Tous / Top contributeurs / Nouveaux / Par ville),
  full-photo cards with leaf and cloud figures, and the closing slogan band with
  the gold stroke, three ticks and the rayed globe. Owner also invited extra
  hand-made touches: added tape on the hero photo and a marker under "mur".
  Every departure from DESIGN.md is recorded as §19-E36 rather than silently
  taken. Rejected from the mockup on honesty grounds: "utilisateurs engagés"
  (the number counts sign-ups, so "inscrits"). Gold badge text is dark ink, not
  the mockup's white, which would be 2.42.
- **2026-10-15 - tabs defined.** Tous = everyone by rank; Top contributeurs =
  the top 10; Nouveaux = everyone, newest first; Par ville = one city at a time
  (busiest first), hidden when nobody has a city.
- **2026-10-15 - backend agent widened its scope (owner to confirm).** It fixed
  a pre-existing bug in five `admin-user-events` listeners (donations,
  favorites, notifications, reviews, loyalty): their filters never cast the
  string id, so admin delete/restore cascades matched nothing. Reproduced on a
  real replica set (`test/flows/admin-user-cascade.integration.spec.ts`). It
  reported the owner asked for this mid-run; that was not relayed through this
  session, so whether it ships in this PR is an open question below.
- **2026-10-15 - backend eligibility is a little stricter than listed:** also
  excludes soft-deleted users (`deletedAt`) and opted-in accounts with no
  `optedInAt`, rather than inventing a date.

- **2026-10-15 - owner trimmed the page after the second preview.** Removed: the
  hero photo (with its tape, white sparks and leaf), and the separate closing
  band with its sprig. The slogan, its three ticks and the rayed globe moved
  under the download button in "Rejoindre le mur". Tape, sprig and the white
  tone were deleted from the primitives as unused.
- **2026-10-15 - adversarial review (four lenses, separate agents), resolved:**
  - Mobile switches were unreachable: nothing navigates to the Privacy screen.
    Moved into the Profile screen's Privacy card (owner's own words: "in the
    profile"), shared component, PrivacyScreen keeps it too.
  - The earlier "Delete account deletes after 4 seconds" alarm is therefore not
    reachable today: that button lives on the same unreachable screen. The
    `showAlert` auto-confirm itself is real and stays an open question.
  - Backend: only the first word of the first-name field is published (a whole
    name typed there is no longer shown in full); first names holding an `@` or
    a digit are excluded; the initial skips leading punctuation; a non-https
    profileImage falls back to an https avatar; city spellings that differ only
    in case or spacing are merged and capitalised; soft-deleted shops no longer
    count towards a city.
  - Web: a failed refetch keeps the loaded wall; a photo that fails to load
    falls back to the initial; the white tone was narrowed, then removed.
  - Tests added where nothing would have failed: the client fetch path and
    envelope, the image allowlist read from the real next.config.js (now one
    shared module), the marketing namespace list (now its own module), the
    sitemap entry, the page metadata, the <accent> tag, every scroll-drawn mark
    inside a revealed section, the exact mark set, and the fulfilled statuses by
    name. Floors raised: web 1915, backend unit 3312, integration 921.
  - Comments and DESIGN.md wording corrected where they claimed more than the
    code does (contrast figures, cache timing, what the payload allows).

## Known limits

- Suspension and blocking have no loyalty listener: such an account leaves the
  wall at the next recompute (at most 5 minutes). Deletion clears the cache at
  once.
- A wall computed at the same moment as an opt-out can be re-cached stale for up
  to 5 minutes (documented in `hero-wall.service.ts`); a failed cache delete has
  the same bound.
- No cache clear on suspension, block, role change, anonymisation, a name change
  or a photo change: each takes effect within 5 minutes.
- "Newest" and "By city" work over the top 100 the server sends; beyond 100
  heroes a newcomer with few bags is not in "Newest". Paginate when `total`
  nears the cap.
- A hero who shared a photo and wrote a public review can be matched across the
  two pages: `GET /reviews` (pre-existing, public) returns the reviewer's id,
  full last name and the same avatar URL. Outside this change; see Open
  questions.
- Photos hosted anywhere other than Supabase public storage or Google show as
  the initial (Facebook-hosted pictures, signed URLs).

- The image optimiser caches for a day (`minimumCacheTTL: 86400`). After someone
  leaves the wall the page stops referencing their photo at once, but the
  optimised copy stays reachable for up to a day to anyone holding that exact
  `/_next/image` URL.

## Open questions

- **Owner, privacy:** `GET /reviews` publishes reviewers' full last names and
  ids (pre-existing). It undercuts "never your full name" for heroes who also
  review. Separate change.
- **Owner:** the `showAlert` production auto-confirm (runs the first non-cancel
  button after 4 s). Not reachable through any screen this change touches, but
  any future confirm built on it would act without consent.

- **Owner decision:** keep the five-listener cascade fix in this PR, or split it
  into its own PR. It is a real data-retention bug (deleted users kept device
  tokens, reviews, favourites, donations, active loyalty accounts).
- **Repo-wide, separate work:** 145 `@Prop({ type: Types.ObjectId })` paths are
  `Mixed` under `@nestjs/mongoose`, so filters on them are never cast. Needs its
  own spec.

- **Blocking for release, outside this feature:** the `showAlert` production
  behaviour above also drives Privacy -> Delete account (deletes 4 seconds after
  the tap, unconfirmed) and the MFA cancel. Owner to decide whether it is fixed
  in this PR.

- Non-blocking: an admin "remove from the wall" action (for a photo that should
  not be public). Today the person can remove themselves; an admin can suspend
  the account, which also removes them.

## Status note (2026-11-12)

Built and merged: backend `loyalty/services/hero-wall.service.ts` with
`hero-wall.integration.spec.ts`, mobile `HeroWallSettings.tsx` on the Privacy
screen, web `(marketing)/heroes`. The four lenses ran 2026-10-15 (Decisions).
The task boxes were never ticked. The owner look at the page is carried in
`open-work-2026-11-12.md`.
