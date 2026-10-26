---
status: done
scope: cross-app
gate:
  pnpm type-check && pnpm --filter @foodwaste/backend check:all && pnpm --filter
  @foodwaste/web check:design && pnpm --filter @foodwaste/mobile test
---

## Intent

Customers earn points for posting about a bag they saved: a video (+30) or a
photo post (+15) on Instagram, Facebook, TikTok, YouTube or another platform we
are on, tagging both @toofreshtowaste and the shop. They send the post link in
the app; an admin or moderator checks it and approves or refuses it. At the same
time the after-pickup moment becomes one sheet (thank-you, donation, rating for
+10, "want more points?") instead of two popups in a row, and the "Write Review"
card under How You Earn turns on and explains all three ways.

Approved design: https://claude.ai/artifact/KW5tSqDsu5insJkphzvqRn sections 5
and 7-10.

## Constraints

- A link box opens only after an order reaches the customer (pickup confirmed
  with the code; delivery see open question 2). One box per customer: their
  latest such order. It stays open until they send a link; their next pickup
  moves it to the new order (the old one closes unsent).
- One link per order: a video or a photo, never both.
- Points are added once, on approval, in one transaction with the decision
  (idempotent: a second approve of the same claim adds nothing).
- The same post URL (normalised) can never be sent twice, by anyone.
- Admin and moderator roles can decide; each decision records who and when.
- Point amounts are admin-changeable settings, defaults 30 and 15 (feedback:
  admin controls everything).
- New `PointReasonCode`s carry the registration chain: mobile `REASON_LABELS`
  and en/fr/ar keys (registration-chains.md).
- No emoji in the new sheet; heart is an icon. Every screen has empty, loading
  and error states. en / fr / ar (RTL).
- The Instagram page is `toofreshtowaste` (owner, 2026-10-26), not
  `toofreshtowaste.tn`.

## Tasks & Acceptance

- [x] 1. Shared: claim status + kind enums, reason codes `SOCIAL_VIDEO`,
      `SOCIAL_PHOTO`, refusal reasons; OpenAPI types regenerated.
- [x] 2. Backend: `SocialPostClaim` schema (user, order, establishment, kind,
      url, normalisedUrl unique, status, decidedBy/At, refusalReason), the open
      box derived from the latest delivered/picked-up order; endpoints: GET my
      box, POST link, GET/PATCH moderator queue; points in the decision
      transaction; push on decision. Real-MongoDB specs, red first.
- [x] 3. Web: Moderation page "Social posts" tab (waiting / approved / refused,
      approve as video or photo, refuse with reason), en/fr/ar, namespaces.
- [x] 4. Mobile: one after-pickup sheet replacing ImpactMoment + ReviewModal
      auto-prompt; Write Review card on with the sheet and link box; order-page
      share card; box states (open / sent / approved / refused / none); activity
      labels; en/fr/ar.
- [x] 5. Discount sheet "Why a discount and not the grand prize?": claim status
      sends bags saved, the minimum and the season dates.
- [x] 6. Gate + four lenses, one wave of fixes.

## Decisions

- 2026-10-26 (owner): user sends the link, admin or moderator approves.
- 2026-10-26 (owner): one link per order, video or photo, never both.
- 2026-10-26 (owner): the box opens after the pickup is confirmed and stays open
  until a link is sent; the next pickup opens it for the new order.
- 2026-10-26 (owner): after-pickup thank-you, donation and rating become one
  sheet, with "want more points?" pointing to Profile > My Points > Write
  Review.
- 2026-10-26: the link is sent from one place, the Write Review sheet in My
  Points; the pickup sheet's "See how" and an order-page card open that same
  sheet. Rejected: a field in Profile (far from the rules) and a field inside
  the pickup sheet (a third task in one moment).
- 2026-10-26: checking is manual; Instagram/TikTok/YouTube APIs cannot reliably
  read another account's tags.
- 2026-10-26 (owner): a refused link reopens the box for the same order, with
  the reason, until the next pickup or delivery.
- 2026-10-26 (owner): delivered orders open the box too, the same as pickups.
- 2026-10-26 (owner): ships in the AAB after the current one; the current AAB
  goes out first with the leaderboard changes.
- 2026-10-26: approve and refuse are `POST /social-posts/moderation/:id/approve`
  and `/refuse`, not one PATCH: each is a separate action with its own body (the
  kind approved, or the reason) and its own errors.
- 2026-10-26: "one live link per bag" and "one live claim per post" are partial
  unique indexes on `{ live: true }`; a refused claim drops `live`, so the same
  bag and the same (fixed) post can be sent again. The post key is the
  normalised link (`parseSocialPostLink`: host without www./m., YouTube by video
  id, query dropped except Facebook's post ids). Rejected: a plain unique url (a
  refused link could never be resent) and an app-side "already sent" read (two
  requests at once both pass it).
- 2026-10-26: the points go in the approval's transaction through
  `creditPointsInTransaction`; `sameKindAs` makes both social codes one kind, so
  an order holds one social award whatever was approved. Badges, the leaderboard
  and the push run after the commit and never undo it.
- 2026-10-26: the points (30 / 15) are server constants sent in the box, so the
  apps never hardcode them. Admin-editable points wait for a runtime config
  reader (`system-config.service.ts` has none).
- 2026-10-26: the moderation queue answers `{ items, points }`, so the web
  approve dialog shows each kind's points from the server instead of its own
  copy of 30 / 15. Rejected: a points field per row (the same value on every
  row) and hardcoding the numbers in the web (they would drift from the server).
- 2026-10-26: social posts are a second view on the existing Moderation page
  (Reports | Social posts), not a new sidebar entry: same audience (admin and
  moderator), same job. Status badges use the DESIGN.md 2.5 solid fills, not the
  legacy tints in `StatusBadge`.

- 2026-10-26: the box also sends the in-app rating's points (`review`, 10,
  `REVIEW_POINTS`) beside video and photo, so neither app hardcodes any of the
  three.
- 2026-10-26: "See how" closes the pickup sheet, then opens Write Review. The
  mock showed it on top; DESIGN.md §13.5 says never a modal inside a modal.
- 2026-10-26: the after-pickup sheet opens by itself once per order, and only
  when it has a donation to thank for or a bag to rate. Its flag keeps the old
  thank-you key (`impact_shown_orders`), so an order thanked by an earlier
  version is not thanked again. The review sheet no longer opens by itself on
  every visit; "Rate your bag" stays on the order page. Rejected: re-opening the
  merged sheet each visit until rated (the thank-you would repeat).
- 2026-10-26: the review form (stars, tags, online and offline send) is one hook
  (`useReviewSubmission`) and one fields component shared by the review sheet
  and the pickup sheet; one test table drives both, so their request bodies
  cannot drift. `ImpactMoment` and its seven keys are deleted.
- 2026-10-26: the link box preselects no kind: the customer says what they
  posted, and the moderator can still approve it as the other kind.
- 2026-10-26: five new Ionicons glyphs, so the subset font is regenerated; it
  ships with the next APK / AAB, which this feature waits for anyway.
- 2026-10-26: claim status gains `grandPrizeMiss` ({bagsSaved, minimumBags,
  season start and end}) beside `bagsShort`, which stays for app builds already
  installed; drop it once no supported build reads it. The sheet shows the block
  only when every number in it is known (rank > 0, a bag missing, both dates
  parse), before and after the voucher is claimed. Its meter is SeasonLockCard's
  (`bagMeterFill`), and the season dates go through one `utils/shortDate` that
  PrizeInfoModal and the link box now share.
- 2026-10-26 (correction, findings F20): the Constraint "the same post URL
  (normalised) can never be sent twice, by anyone" and Task 2 "normalisedUrl
  unique" do not describe what was built, and are corrected here rather than
  rewritten. The field is `urlKey` (the post key from `parseSocialPostLink`),
  and it is unique only among live claims (`uniq_live_claim_per_post`, partial
  on `live: true`): a pending or approved post cannot be sent again, by anyone,
  but a refused post can (the customer fixes it and sends the same link), as the
  earlier Decision on partial unique indexes already says.
- 2026-10-26 (findings F1-F3): the post key is now canonical per platform, so
  one post has one key whatever the spelling: `instagram/<code>` for `/p`,
  `/reel`, `/reels`, `/tv` (also under the author's handle), `x/<id>` for X and
  Twitter whatever the handle or what follows the id, `tiktok/<id>` for a video
  or photo, `tiktok-short/<code>` for `vm.` / `vt.tiktok.com` and
  `tiktok.com/t/`, `youtube/<id>`, `facebook.com/<path>?<post params>` with
  `fb.com` folded into `facebook.com` (a single path segment is a post only for
  `permalink.php`, `story.php`, `photo.php`, `photo` or `watch` with a post
  parameter, or on `fb.watch`), and `linkedin/activity/<id>` for `/posts/` and
  `/feed/update/` when they carry an activity id. Profile and home pages return
  null. The stored link has a lower-case scheme and host. Nothing is in
  production, so stored keys are not migrated. `photo` (the current
  `facebook.com/photo/?fbid=` shape) and the Instagram author path were added
  beyond the findings' list: without them a real post link is refused as not a
  post.
- 2026-10-26 (findings F4-F10): a moderator cannot decide their own claim (403
  `SOCIAL_POST_OWN_CLAIM`, checked before any write); `approvableKinds` (shared)
  is the one rule for what a claim may be approved as, used by the server (400
  `SOCIAL_POST_KIND_NOT_ALLOWED`) and the web dialog; approval needs the
  claimant `ACTIVE` (409 `SOCIAL_POST_USER_INACTIVE`); a new refusal reason
  `order_cancelled` closes a claim whose order was refunded or cancelled; the
  refusal push offers "send another link" only while the bag is still the
  latest; the push leaves out a missing shop. Account erasure deletes the
  claims, on `admin.user.deleted` with `hardDelete` only: a closing can be
  undone for 30 days, and the anonymisation task emits the event again with
  `hardDelete` when it erases. Rejected: deleting on every `admin.user.deleted`
  (a restored account would lose its pending links) and an index on `userId` for
  the erasure (a rare delete over a small collection does not pay for an index
  on every insert).

## Open questions

- Non-blocking: admin-editable social post points (needs a runtime config reader
  first).
- Resolved 2026-10-26: `NEXT_PUBLIC_SOCIAL_INSTAGRAM` is not set in Vercel, so
  `seo.config.ts` falls back to `instagram.com/toofreshtowaste/`.
