---
status: done
---

# Social post points - four-lens findings (2026-10-26)

Review of `origin/master...feat/social-post-points` after task 5. Each lens ran
as its own agent; every finding below was re-read against the code before it was
listed. Fix wave: W-1 .. W-4. Not fixed items say why.

## Backend + shared (W-1)

- [x] F1 `social-post-link.ts` key is built from the host: `x.com` /
      `twitter.com`, `fb.com` / `facebook.com`, `instagram.com/reel/X` / `/p/X`,
      `/status/1/photo/1` / `/status/1` give two keys for one post, so the
      unique index lets the same post be paid twice.
- [x] F2 a profile page (`instagram.com/toofreshtowaste`, `tiktok.com/@user`,
      `x.com/user`) parses as a post; the doc comment says it is not one.
- [x] F3 `HTTPS://...` passes the `/i` pattern and is stored as typed; the web
      panel's `startsWith('https://')` then calls a valid link unsafe.
- [x] F4 a moderator can approve their own claim
      (`claim.userId === moderatorId`).
- [x] F5 a PHOTO claim can be approved as VIDEO (15 -> 30); the rule is only
      video -> photo. Server and the web approve dialog.
- [x] F6 an order refunded / cancelled while its claim is pending: approve 409s,
      the claim stays pending for good, and no refusal reason fits.
- [x] F7 approval pays a claimant who is no longer ACTIVE (suspended, closed,
      anonymised).
- [x] F8 account erasure leaves `socialpostclaims` rows with the person's post
      URL; nothing anonymises them.
- [x] F9 refusal push says "send another link from My Points" even when the box
      has moved to a newer bag (or the order was refunded); same for the
      `refuse` doc comment.
- [x] F10 establishment missing: push copy reads "the bag from ." with an empty
      shop.
- [x] F11 tests: counters (`totalBagsSaved`, `totalOrdersCount`) unchanged by an
      approval; `afterPointsCredited` gets the claimant's id; `RateLimitGuard`
      on `POST /social-posts`; push copy in `ar` for every reason; approve
      racing refuse.

## Web (W-2)

- [x] F12 `useSocialPostQueue` keeps the previous tab's rows
      (`keepPreviousData`) while the new tab loads: decided rows show Approve /
      Refuse.
- [x] F13 deciding the last row of page N > 1 leaves `page` past `totalPages`:
      empty state while `total > 0`.
- [x] F14 tests: a second page is reachable (`totalPages` read from `meta`).

## Mobile (W-3)

- [x] F15 `SocialPostLinkBox` `<LinkForm>` has no `key={order.id}`: after a 409
      moves the box to another bag, the old kind, link and "tagged" carry over.
- [x] F16 `AfterPickupSheet` "want more points?" and "See how" show whatever the
      box says; not gated on the box being open for this order (ShareBagCard
      is).
- [x] F17 a `social_post_decided` tap lands on Loyalty with the link box closed:
      the decision is not on screen.
- [x] F18 "Write Review - Up to +N" shows the video points alone; a bag earns
      the review and a post (separate awards), so the most is review + video.
- [x] F19 tests: 409 moving the box to another bag; confirm-pickup invalidating
      the box; the sheet's online review error row; LoyaltyScreen wiring (card
      opens the sheet, the number it shows).

- [x] F21 `OrderDetailsScreen` auto-open has no "another sheet is up" guard: a
      tap on "Rate your bag" or the share card inside the 800 ms delay puts the
      after-pickup sheet on top of it (two modals; DESIGN.md §13.5).
- [x] F22 the old `reviewDismissedRef` (nothing reopens by itself on this visit)
      is gone: an offline review the queue later refuses clears the reviewed
      flag, and the sheet opens by itself mid-visit.
- [x] F23 `common.comingSoon` is dead in en / fr / ar (HowYouEarnGrid was its
      only reader).

## Docs (W-4)

- [x] F24 `apps/mobile/MOBILE_AUDIT.md:187` cites the deleted
      `ImpactMoment.tsx:151,159`.

## Spec (W-4)

- [x] F20 Constraint "the same post URL can never be sent twice, by anyone" and
      Task 2 "normalisedUrl unique" disagree with the recorded decision
      (`urlKey`, unique while live; a refused post can be sent again). Append a
      correction; do not rewrite the Decision.

## Not fixed, with the reason

- DiscountClaimModal has no `bagsShort` fallback against a server without
  `grandPrizeMiss`: the backend deploys on merge, before any app build with this
  code ships; against a rolled-back server the block is hidden, never wrong.
- Lens 4 "social approvals inflate `totalBagsSaved`": false. `SOCIAL_*` are not
  in `ORDER_COMPLETION_CODES` (`order-points-row.util.ts:15-18`). The missing
  assertion is F11.
- Trigger literal `social_post_decided` duplicated in backend enum and mobile:
  every trigger follows that pattern today; a shared trigger list is its own
  change. Open question.
- The after-pickup sheet keeps the `impact_shown_orders` key, so an order whose
  donation thank-you an older build showed gets no automatic rating prompt after
  the update; "Rate your bag" stays. A new key would show those people a
  thank-you they already saw. Once per order is the owner's rule.
- The 10 glyphs dropped from the Ionicons subset are unused:
  `src/__tests__/iconFontSubset.test.ts` re-runs the scan against the font.
- A claim whose sender was suspended or closed after sending it cannot be
  approved (`SOCIAL_POST_USER_INACTIVE`) and no refusal reason fits, so it stays
  in the queue. A non-ACTIVE account cannot sign in
  (`access-token-subject.ts:96`), so this needs a status change after the link
  was sent; rare. Open question: a reason `account_closed`, or hide such rows.
- Erasure deletes an approved claim too: after an admin restore the box for that
  bag reads open again; `SOCIAL_POST_ALREADY_PAID` still blocks a second
  payment, so the cost is a link the moderator has to refuse.
- `mutate:changed` (unit) fails its dry run on anything related to
  `notification-copy.spec.ts`, which reads `apps/web/src/messages` by a relative
  path the Stryker sandbox lacks. The fix wave used a scratch config.
- `vm.tiktok.com/ABC` vs the long TikTok link of the same video: one is a
  redirect; resolving it needs a request to TikTok. The moderator refuses it as
  `link_already_used`.

## Closed (2026-12-06 audit)

Raw review output; fixed in waves W-1 to W-4 of that branch.
