---
status: in-review
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/web
  type-check && pnpm --filter @foodwaste/web check:design
---

## Intent

Owner request 2026-12-06: a Surprise Bag (bag listing) carries a photo like a
manual offer. The merchant sets it in the bag form on the web dashboard, sees it
on today's bag card and in the bag list, and a photo set while today's bag is on
sale shows on that offer at once. The photo is optional; with none, the form and
today's card remind the merchant that bags with a photo sell better.

## Constraints

- Owner 2026-12-06 (1): a photo added or changed while today's bag is on sale
  changes the offer customers see at once; booked orders keep their own copy
  (`OrderItem.offerImage`), untouched.
- Owner 2026-12-06 (2): the photo is optional (the default bag keeps selling).
- The server already stores it (`PUT /bag-listings/:id/image`,
  `BagListingsService.setImage`); each day's offer copies it at publish only.
- Size limit: the storage service's `SUPABASE_MAX_FILE_SIZE_MB` (10 when unset);
  types JPEG, PNG, WebP as the route documents.

## Tasks & Acceptance

- [x] Backend: `setImage` also sets `images: [image]` on today's offer of that
      listing while it is on sale or paused (ACTIVE, SOLD_OUT, PAUSED, pickup
      not over), purges the discovery caches when it changed one; orders
      untouched; other listings, past days, cancelled/expired/suspended offers
      untouched; a refused caller changes nothing. Real-MongoDB HTTP spec, red
      first.
- [x] Backend: a cancelled day reopened shows the bag's current photo.
- [x] Web: photo field in the bag form (pick, preview, replace), uploaded after
      create/update; a failed upload keeps the bag and shows the server's
      translated reason; the next Save updates the saved bag, never a second
      one.
- [x] Web: thumbnail on today's card and in the bag list; reminder when none.
- [x] en / fr / ar keys; check:design; tests incl. RTL.

## Decisions

- 2026-12-06: the offer is updated in `OffersService` (it owns offer writes and
  the discovery cache purge), called by `BagListingsService.setImage` after the
  listing write. Rejected: updating from the controller (two writes a caller
  could split) or from `DailyBagsService` (the listing service owns the photo).
- 2026-12-06: today's offer only (`listingId` + today's `availabilityDate`,
  pickup not over): a listing has one live offer per day (`offers_listing_day`)
  and a pickup ends by midnight, so no earlier day's offer is on sale.
- 2026-12-06: statuses ACTIVE, SOLD_OUT, PAUSED. A paused offer (the shop's own
  pause, the owner hold, a shop stop) gets the photo now, so customers see it
  the moment it resumes; a held or stopped shop may set its photo (the route
  checks staff, not trading). CANCELLED, DRAFT, EXPIRED, SUSPENDED (moderation)
  are left as they are.
- 2026-12-06: a cancelled day reopened by the shop (`DailyBagsService.publish`)
  takes the bag's current photo, so a photo changed while it was cancelled is
  the one customers see when it is back on sale.
- 2026-12-06: web uploads after the bag is saved (create needs the id). If the
  upload fails, the bag stays saved, the form stays open on that saved bag with
  "saved, photo not saved: <server reason>", and Save then updates it and
  retries the photo, never creating a second bag.
- 2026-12-06: no size check in the browser. The limit is
  `SUPABASE_MAX_FILE_SIZE_MB`, set per deployment (10 when unset); a number
  copied into the web app would drift from it. The server's FILE_TOO_LARGE
  refusal names the real limit in the merchant's language, shown under "saved,
  photo not saved". Rejected: a shared constant (the env overrides it).
- 2026-12-06: the photo field (`merchant/photo-field.tsx`: `usePhotoPick`,
  `PhotoField`, `PHOTO_ACCEPT`) is one module used by the one-off offer panel
  and the bag form. Thumbnails are a plain `img` with a placeholder on error, as
  the merchant offer card shows offer photos (not every storage URL is in
  `next/image`'s remote patterns).
- 2026-12-06: accepted race: a publication whose transaction read the bag before
  a photo write and commits after it puts the old photo on sale; the window is
  that transaction's few milliseconds, and the next photo save or a cancel and
  reopen shows the current one.

## Open questions

None blocking.
