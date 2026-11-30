---
status: done
scope: cross-app
gate:
  pnpm type-check && pnpm --filter @foodwaste/backend check:all && pnpm --filter
  @foodwaste/web test && pnpm --filter @foodwaste/mobile test
---

## Intent

One image store and one carbon factor (owner, 2026-11-24). Every photo the
product stores is in Supabase (Google account pictures stay on Google): the
public store page shows the store's own photo, and prize images are uploaded to
Supabase instead of pasted as Cloudinary or Google Storage links, so Cloudinary
leaves the product. Every CO2 figure uses the one sourced factor (FAO 2013, 2.5
kg CO2e per kg of food), so no unsourced per-category factor reaches a merchant,
a customer or the ESG page.

## Constraints

- Prize image URLs must be our own Supabase public storage (project host from
  `SUPABASE_URL`, bucket `SUPABASE_STORAGE_BUCKET`), not any `*.supabase.co`:
  the old allow-list existed to refuse arbitrary hosts.
- Changing a factor is a methodology change: raise `IMPACT_METHOD_VERSION` and
  restate stored order lines with a release step (`order-line-impact-v2` is the
  pattern; release steps run on every deploy and are never recorded).
- Copy in en / fr / ar together; no technical text reaches the user.
- Store photo: `next/image`, only hosts in `image-remote-patterns.js`; the
  initial stays when there is no photo or the URL is not optimisable.

## Tasks & Acceptance

- [x] Store photo on `/m/[slug]`: the first of `store.images` in the hero's
      avatar box, the initial otherwise; real-browser store test still green.
- [x] Prize image upload (admin): `POST` multipart, one image, Supabase, preset
      sized for a thumbnail, returns the URL; web prize form uploads instead of
      a URL field; mobile thumbnail loads the URL as is.
- [x] `CDN_IMAGE_PATTERN` replaced by an own-storage check; Cloudinary and
      Google Storage gone from code (mobile `cloudinarySizedUrl` removed).
- [x] CO2: one factor for every food; per-category carbon factors removed;
      `IMPACT_METHOD_VERSION` 3; one release step restates every line below the
      current version; copy that promised per-category factors updated.
- [x] Gate for the scope, adversarial review, PR (#211, wave 1).

Wave 2 (owner 2026-11-24: "fix the not fixed ones", takedown approved), same PR:

- [x] Business licences private: stored in a private bucket
      (`SUPABASE_PRIVATE_BUCKET`), referenced by object path, read only through
      a short-lived signed URL by the roles allowed to see them; licences
      already in the public bucket moved (idempotent release step) and the
      public copy deleted.
- [x] Unused prize pictures deleted: the old object when a saved prize picture
      is replaced or removed (if nothing else references it), and a daily sweep
      of `prizes/` objects older than 7 days that no season references.
- [x] Prize link rules: an unchanged stored link is accepted on PATCH (the
      own-storage rule applies to new links only); the own-storage check builds
      the prefix exactly as supabase-js does; the web form gets our storage
      prefix and size limit from the API instead of guessing.
- [x] `SUPABASE_MAX_FILE_SIZE_MB` validated at boot; every multer refusal on the
      prize route is a catalogued code; PrizeBuilder uses `prizeLabel` and a
      design token for its badge text.
- [x] Release step `order-line-impact` counts and logs lines it cannot restate
      (missing or non-number version).
- [x] CO2 shown from bag counts uses stored order lines wherever the figure is
      about real orders; a figure that is a hypothetical (calculator) says so.
- [x] Takedown: a store hidden, suspended, rejected, stopped or renamed takes
      its public page down at once: the API calls a secret-protected web route
      that revalidates that store's pages in every locale; the 5-minute expiry
      stays as the fallback when the call fails.
- [x] Gate for the scope, review lenses, PR #211 updated.

## Decisions

- 2026-11-24 - Store photos and prize images both in Supabase (owner: "use
  supabase also and remove cloudinary if not needed now"). Cloudinary was never
  connected: no upload, no env var; only an allow-list for pasted prize links
  and a mobile URL resizer.
- 2026-11-24 - CO2 per kg is the FAO 2013 average for every food (owner: "do the
  needed in co2"). The five category factors (meat 27, fish 13.6, dairy 9.8,
  vegetables 2.0, fruit 1.1) had no source and matched only categories
  containing those words; the app's own categories (pizza, bakery, burger,
  sushi...) already used the average. Rejected: sourcing each category from
  Poore & Nemecek 2018 - a bag's contents are unknown, a free-text category is a
  poor proxy (a "chicken salad" matched meat), and Too Good To Go also counts
  one average per bag.

- 2026-11-24 - One release step `order-line-impact` restates every line below
  the current method version, from what the line stores (methods 1-3 never
  changed weights). Rejected: a v3 step beside the v2 one; re-reading offers.
- 2026-11-24 - Prize upload is its own `PrizeImageAdminController`
  (`POST /voting/admin/prize-images`, admin + moderator), so no existing test
  module gains a constructor dependency. A prize link must equal its canonical
  form on our exact `SUPABASE_URL` origin and bucket, https only. Rejected:
  normalising the link (lets `..`, `%2e%2e`, backslashes through).
- 2026-11-24 - The store page shows its photo through one shared
  `PhotoOrInitial` (also the heroes wall), helpers in `lib/photo.ts`.

- 2026-11-24 - Every legal document type is private, not only the business
  licence (the owner ID is personal data). Stored as an object path in the
  existing `SUPABASE_PRIVATE_BUCKET`, opened through
  `GET /establishments/:id/documents/:documentType/url` (300 s signed URL, owner
  / admin / moderator / assigned manager). Rejected: signing inside
  `GET /establishments/:id` (cached answer, one storage call per request).
  Release step `establishment-documents-private` moves old public copies only
  when the bucket is set explicitly and is private.
- 2026-11-24 - The own-storage rule moved from the DTO to the season write: a
  season keeps any link it already holds; only new links must be ours. The web
  form reads the storage prefix and upload limit from
  `GET /voting/admin/prize-images/settings`.

- 2026-11-24 - Takedown: `StorePageRevalidationService` (CommonModule) POSTs
  after the commit and the API cache clear, 3 tries, never throws; web
  `POST /api/revalidate/store` checks a bearer `STORE_PAGE_REVALIDATE_SECRET`
  (timing-safe, 503 when unset) and clears the store tag, every locale path, the
  list and the sitemap. It also redraws on approval / reactivation. The 5-minute
  expiry stays as the fallback. Rejected: a queue or domain event (more parts,
  same fallback).
- 2026-11-24 - CO2 about real orders (admin analytics, public stats, hero wall,
  mobile impact row via `GET /loyalty/account` `impact`) reads stored line
  impact; the revenue calculator stays a per-bag estimate.

- 2026-11-24 - The prize sweep grace is 7 days, not a day: a picture uploaded in
  a form left open overnight must survive until the season is saved.
- 2026-11-24 - Wave 2 review: the takedown box reopened (owner rename, trial
  lapse, store-stop sweep and payment webhook did not call the website); fixed
  in the review wave.

## Open questions

- Non-blocking, owner: the per-category unit weights used when a merchant states
  no weight (bakery 0.8 kg x surprise-bag 2.5 = 2 kg) are unsourced too and
  disagree with the methodology's 1 kg per bag. Align every bag of no stated
  weight to 1 kg? It lowers bakery totals.
- Non-blocking, owner: packaging (0.15 kg/kg) and energy (4.2 kWh/kg) on the
  merchant ESG page have no source.
- Answered 2026-11-25 (owner ran it: no results): read-only count of prizes
  whose `imageUrl` is not our Supabase storage (a season edit would refuse
  them).
- Non-blocking, own PR (privacy): `SupabaseStorageService.uploadFile` ignores
  `makePublic`, so establishment business licences ("private - signed URLs")
  land in the public bucket.
- Non-blocking: PrizeBuilder hardcodes "Prize {n}" (key `prizeLabel` unused) and
  `text-[10px]`.
- Non-blocking: CO2 from bag counts (admin analytics, public stats, hero wall,
  mobile ImpactStatsRow, web RevenueCalculator) uses the same 2.5 factor but
  counts bags, not stored lines.
- Non-blocking: an uploaded prize picture that is replaced, removed or never
  saved stays in the bucket (no cleanup).
- Non-blocking: changing `SUPABASE_URL` or the bucket makes every stored prize
  link fail the check; nothing re-points them.
- Non-blocking: a stored line with `impact` but a missing or non-number
  `methodVersion` is skipped by `order-line-impact` and not counted in its log
  (none expected: every method wrote a number).
- Non-blocking: after the restatement, cached CO2 (sustainability cache, store
  pages) shows the old figure until it expires (minutes).
- Non-blocking: the web form's "ours" check is `isOptimisablePhoto` (any
  Supabase project) since the web has no Supabase env; the API has the exact
  rule. The 10 MB in the form and its copy is fixed, not read from the API.
- Non-blocking: a `SUPABASE_URL` with a path ending in `//` would make the
  upload URL and the check disagree (ours has no path).
- Blocking before merge is also why a PATCH that resends an unchanged legacy
  prize link is now a 400 (validation runs before the unchanged-field rule).
- Non-blocking: `SUPABASE_MAX_FILE_SIZE_MB` is not checked by env validation (a
  non-number turns the service size check off); other multer refusals on the
  prize route (wrong field name, malformed multipart) answer multer's English
  text.
- Wave 2 noticed: a trial or subscription lapse does not call the website
  (5-minute expiry applies); `GET /loyalty/account` has no documented response
  schema (mobile type hand-written); admin analytics cache serves old CO2 until
  it expires; `deleteDocument` / `verifyDocument` refuse additional documents
  (no by-id route); a private object uploaded before a failed DB write, or a
  middle object from two replaces at once, is left in the bucket; stored
  `additionalDocuments` without an `_id` cannot be opened by id (likely none:
  every save of one failed before the schema fix).
