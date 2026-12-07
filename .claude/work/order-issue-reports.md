---
status: done
scope: cross-app
gate: >-
  pnpm --filter @foodwaste/shared test; pnpm build:deps; pnpm --filter
  @foodwaste/backend check:ts + order-issue and cancel-window specs on the local
  replica set (test:db); pnpm --filter @foodwaste/mobile type-check + test; pnpm
  --filter @foodwaste/web type-check + test; then
  .claude/rules/adversarial-review.md
---

# Order issue reports and the 30-minute cancel window

## Intent

A consumer who has a problem with an order reports it from the app, picking a
reason from a short list, and the support team gets one email with everything
needed to act on it (order, store, times, both parties' contact details, the
photo). Cancelling an order paid online is allowed only in the first 30 minutes
after the payment succeeds, and refunds happen only then, when the store cancels
a paid order, or when support accepts a report. Owner decisions, 2026-10-21, in
conversation.

## What the code did before (verified 2026-10-21)

- There is **no refund cron** and no call to a Konnect refund API anywhere.
  Every "refund" is bookkeeping: `KonnectOrderService.processRefundRequest`
  (`payments/services/konnect-order.service.ts:610`) reverses the wallet SALE,
  reverses legacy commission rows, and opens a `RefundRequest` (`pending`) that
  nothing ever closes. A human refunds in the Konnect dashboard.
- A consumer could cancel a Konnect-paid order at any time before pickup
  (`orders/order.service.ts:1708-1742`), which set `REFUND_PENDING` and opened a
  `consumer_cancel` refund case. The mobile app has **no cancel button**; only
  the API allowed it.
- Orders store no payment-success time. The paid transition is the
  `findOneAndUpdate` at `konnect-order.service.ts:312`.
- `SUPPORT_EMAIL` defaults to `support@foodwaste.com`
  (`config/env.validation.ts:169`).
- Reusable: `common/services/supabase-storage.service.ts` (sharp to WebP),
  `react-native-image-picker` in mobile, the radio-list sheet in
  `apps/mobile/src/features/driver/components/ReportProblemSheet.tsx`.

## Constraints

- **Shared rules are the single source.** `packages/shared`: `OrderIssueReason`,
  `OrderIssueStatus`, `ONLINE_CANCEL_WINDOW_MS`, `ORDER_ISSUE_REPORT_WINDOW_MS`,
  photo limits, and the pure functions `paidCancelDeadline`,
  `canCancelPaidOrder`, `checkOrderIssueEligibility`,
  `availableOrderIssueReasons`, `isOrderIssuePhotoRequired`
  (`utils/order-issue.utils.ts`, 73 tests). Backend enforces with them; mobile
  only shows buttons with them. Never re-implement a rule locally.
- Online payment is off in production (`FEATURE_ONLINE_PAYMENT`), so most orders
  are cash. Reports work for cash and online orders alike; compensation is
  online-only for now (support decides; a cash report gets no automatic
  outcome).
- Pre-authorisation (hold) is not built: Konnect support for it is unverified.
  Money already goes to the platform, and merchants are paid later from
  `pendingBalance` by the payout task - that is the delayed-payout model.
- Photos are personal data: private bucket, signed URL in the support email,
  EXIF stripped, never in MongoDB.
- Backend rules from CLAUDE.md apply: `@ObjectIdParam`, error codes in
  `en.ts`/`fr.ts`/`ar.ts`, a frequent cron takes a slot in
  `cron-schedule.constant.ts`, deadlines live in MongoDB with a sweep, new
  schema indexes go through the release step, real-MongoDB integration specs.

## Contract

### Cancel window (backend `OrderService.cancel`, consumer branch)

- A consumer cancel of an order where `isPaidOnline(order)` is allowed only when
  `canCancelPaidOrder(order, now)`. Otherwise 400 `CANCEL_WINDOW_CLOSED`. The
  refund path inside the window is unchanged (`consumer_cancel` case).
- Merchant and admin cancels are unchanged (they still open a refund case).
- Cash / unpaid cancels keep their existing rule (1 hour before pickup).
- `order.paidAt` is set in the same atomic update that flips the order to PAID.
  No backfill: an order paid before this has no window (the shared function
  returns null), which is the safe side.
- When a refund case is opened for a consumer cancel or a merchant cancel,
  support is emailed so someone actually refunds it (same durable mailer as
  reports, below).

### Issue report (new backend module `order-issues`)

- `POST /api/v1/orders/:orderId/issues`, `multipart/form-data`: `reason`
  (OrderIssueReason), `description` (optional, at most 1000 chars; at least 10
  for OTHER), `photo` (one file, optional unless
  `isOrderIssuePhotoRequired(reason)`). Consumer role, must own the order.
  Throttled.
- Order: ownership, then `checkOrderIssueEligibility`, then photo rules, then
  the duplicate check, all **before** any upload. Photo: at most
  `ORDER_ISSUE_PHOTO_MAX_BYTES`, mime in `ORDER_ISSUE_PHOTO_MIME_TYPES`, and
  sharp must decode it (magic bytes, not the declared mime); `limitInputPixels`
  set; auto-rotate, resize to `ORDER_ISSUE_PHOTO_MAX_EDGE_PX` long edge, WebP,
  metadata stripped. Upload to a private Supabase path
  `order-issues/<orderId>/<uuid>.webp`, then insert. If the insert fails
  (including E11000 from a race), delete the uploaded object.
- One report per order: unique index on `orderId`. A second report is 409
  `ORDER_ISSUE_ALREADY_REPORTED`.
- Error codes: `ORDER_ISSUE_NOT_ELIGIBLE`, `ORDER_ISSUE_WINDOW_CLOSED`,
  `ORDER_ISSUE_ALREADY_REPORTED`, `ORDER_ISSUE_PHOTO_REQUIRED`,
  `ORDER_ISSUE_PHOTO_INVALID`, `ORDER_ISSUE_DESCRIPTION_REQUIRED`,
  `CANCEL_WINDOW_CLOSED`, translated in en / fr / ar.
- `GET /api/v1/orders/:orderId/issue`: the consumer's report for that order
  (reason, status, createdAt) or `data: null`. No photo URL in the response.
- Response: `{ id, reason, status, createdAt }`.
- `OrderIssue` document: `orderId` (unique), `consumerId`, `establishmentId`,
  `reason`, `description`, `photoPath`, `status` (default `open`),
  `supportEmailSentAt`, `supportEmailAttempts`, timestamps.

### Support email

- To `SUPPORT_EMAIL` (default becomes `support@toofreshtowaste.com`), `Reply-To`
  the consumer. Subject carries the order number and the reason.
- Body: reason and the consumer's text (HTML-escaped), order number and id,
  status, delivery mode, payment provider and status, amounts in TND, created /
  paid / picked up or delivered / expiry times in Africa/Tunis, the items; store
  name, address, email, phone; consumer name, email, phone; a signed photo link
  valid 7 days.
- Durable: sent after the insert commits; on failure the document keeps
  `supportEmailSentAt: null` and a 5-minute sweep (its own cron slot) retries up
  to 5 attempts. The same applies to the refund-case email.

### Mobile

- OrderDetails: a **Cancel order** action while `canCancelPaidOrder` is true,
  showing the time left, with a confirmation; it calls the existing
  `ordersService.cancelOrder`. A **Report a problem** action while
  `availableOrderIssueReasons(order).length > 0` and no report exists; once
  reported, a card saying the team will reply by email.
- Report screen: the available reasons as large, plainly worded choices with an
  icon each; a text box (required for "Other"); one photo from camera or gallery
  (`maxWidth/maxHeight 1600`, `quality 0.8`, JPEG), required for the two food
  reasons with the reason why shown; submit with loading, success and translated
  error states. en / fr / ar, RTL checked.

### Web

- Terms 2.6 (cancellation) and 4.3 (refunds) describe the rules above, in en /
  fr / ar.

## Tasks & Acceptance

Numbers below are from the lead's own gate run on 2026-10-21, after both review
fix rounds, not copied from the agents' reports.

- [x] Shared rules and tests: 13 suites / 876 tests pass; build OK
- [x] Backend: `paidAt`, cancel window, `order-issues` module, support mailer +
      sweep (idempotency key, per-item lease, time budget, deploy-window cases),
      privacy erase/export, upload error mapping, private-bucket startup check,
      error codes, `SUPPORT_EMAIL` default. `check:ts` clean; eslint 0 errors on
      every changed file; unit 218 suites / 3,545 pass (7 skipped, skipped
      before this work too); integration on a real replica set 8 suites / 212
      pass (order-issues, order-issues-privacy, cancel-window,
      late-attempt-payment, refund-wallet-reversal, pickup-refund-event-flow,
      payment-expiry-race, delivery-inventory). Wallet reversal and pickup move:
      29 tests, 16 mutations, all red (lead). Backend review round: 47
      mutations, all red (agent's report; the lead re-ran the suites, not the
      mutations).
- [x] Mobile: cancel and report actions, report screen, error-code parity, the
      reported card kept after the window and on cancelled / refunded orders.
      type-check clean; 195 suites / 3,431 tests / 430 snapshots pass.
- [x] Web: Terms 2.6, 4.3 and Terms of Service §6 match the code in en / fr /
      ar; `copy-truth.test.ts` reads the shared constants (every mutant red).
      type-check clean; 108 suites / 3,004 tests pass.
- [x] `pnpm check:lockfile` passes (no manifest changed)
- [x] Second adversarial review (four lenses) on the fixed code - running - done
      in code (audit 2026-12-07: `.claude/work/order-issue-reports.md:520`
      lenses ran 2026-10-22)

### Not verified

- The mobile flow against the real backend endpoints: no device or emulator run.
  Coverage is unit, component, and real-MongoDB backend tests.
- `verify:indexes:strict`: needs the deploy `DATABASE_URL`. New indexes on
  `order_issues` and `refund_requests`; the release step builds them on deploy.
- A real send through Resend: the idempotency header is checked against Resend's
  docs and unit tests only.
- The private Supabase bucket: it does not exist until the owner creates it.
- `check:all`: its docs step fails on 32 module READMEs this work does not
  touch.

## Decisions

- 2026-10-21: dedicated `order-issues` module rather than the moderation
  `reports` collection: reports need ownership, a time window, one per order, a
  photo and an email, none of which the moderation module has.
- 2026-10-21: the 30-minute window starts at payment success, not order creation
  (owner). Before `paidAt` existed there is no window.
- 2026-10-21: "Shop closed" is reportable on a pickup order the consumer never
  collected (reserved, confirmed, ready, expired), 24 hours from `expiresAt`.
- 2026-10-21: WebP conversion happens on the server, not trusted to the client;
  the client only shrinks the upload.
- 2026-10-21 (mobile): cancel and report live in one `OrderSupportSection` on
  OrderDetails, after "Rate your bag". Its clock (`useOrderSupportState`)
  re-reads the time every 15 s only while the cancel countdown shows, once at
  each window's close (chunked to 1 h), and on focus; with no window open no
  timer runs, and the countdown re-renders the section, not the screen.
- 2026-10-21 (mobile): the report lookup (`GET .../issue`, key
  `['orders','issue',id]`, staleTime SHORT) runs only while a reason is open, so
  history lists cost no requests. While it loads the button is hidden (no flash
  before the "reported" card); if it fails the button still shows, because the
  server refuses a duplicate with a translated 409. A successful report seeds
  that key instead of refetching.
- 2026-10-21 (mobile): the cancel API requires `reason` (5-500 chars) but the
  consumer is not asked for one; the app sends a fixed English sentence for
  support's records (`CONSUMER_CANCEL_REASON`). Confirmation is the app's
  existing `Alert.alert` pattern, naming the order, "Keep my order" as the
  cancel-style button. Cash orders get no cancel button (spec: online only).
- 2026-10-21 (mobile): report types are hand-mirrored in
  `features/orders/types/orderIssue.types.ts` because the backend module was
  built in parallel and not in the OpenAPI output yet; replace with `ApiSchemas`
  after `pnpm generate`.
- 2026-10-21 (mobile): no new permission. The manifest declares no CAMERA
  permission, so the camera intent needs none (react-native-image-picker 7.2.3
  `isCameraPermissionFulfilled`), and the gallery is the system picker. iOS asks
  on first use with the existing purpose strings. Photos: maxWidth / maxHeight
  1600, quality 0.8, no base64, iOS `assetRepresentationMode: 'compatible'`
  (JPEG, not HEIC); the client refuses types outside
  `ORDER_ISSUE_PHOTO_MIME_TYPES` and files over `ORDER_ISSUE_PHOTO_MAX_BYTES`
  before upload.
- 2026-10-21 (mobile): the submit button stays disabled until the report is
  valid, with one line under it naming what is missing (reason, photo, or 10
  characters for "Other"); after a failure the same button reads "Try again".
  Icons are all in the shipped Ionicons subset, so the font was not regenerated.
- 2026-10-21 (backend): the support-email outbox lives on the documents
  themselves (`supportEmailSentAt`, `supportEmailAttempts`,
  `supportEmailLastAttemptAt` on `order_issues` and `refund_requests`), not in a
  separate collection. A send claims the document with one atomic
  `findOneAndUpdate` (attempts +1, lease stamp); the sweep skips a claim younger
  than the 4-minute lease, so the immediate send and the sweep never both mail a
  case. At most 5 attempts. Rejected: a Bull job per email (lost with Redis, and
  CLAUDE.md says deadlines live in MongoDB anyway).
- 2026-10-21 (backend): refund cases reach the mailer two ways: the in-process
  event `refund-case.opened`, emitted after the cancel transaction commits
  (consumer cancel, merchant cancel, account closure), and the 5-minute sweep
  (`SUPPORT_EMAIL_SWEEP`, second 10, its own slot). Admin cancel paths emit
  nothing and rely on the sweep; that was chosen over threading the emitter
  through every admin path. Only `consumer_cancel` and `merchant_cancel` are
  mailed. Refund cases created before this have no `supportEmailAttempts`, so
  the `$lt` filter never matches them: no flood of old cases on deploy.
- 2026-10-21 (backend): someone else's order answers 403 `ACCESS_DENIED` and a
  missing one 404 `ORDER_NOT_FOUND`, the same as every other order route, rather
  than 404 for both.
- 2026-10-21 (backend): an oversize photo is refused by multer's `fileSize`
  limit with 413 `PAYLOAD_TOO_LARGE` before it is buffered whole, not with
  `ORDER_ISSUE_PHOTO_INVALID`. Mobile refuses oversize files before upload, so
  this is only reached by a client that skips that check.
- 2026-10-21 (backend): the private bucket is `SUPABASE_PRIVATE_BUCKET` (default
  `private-uploads`); the existing `uploads` bucket is public and was not
  reused. The owner creates the bucket (private) in Supabase; the code does not
  create it.
- 2026-10-21 (backend): multipart bodies do not pass through
  `GlobalSanitizationMiddleware`, so the description is stored as typed and
  escaped on output. The only place that renders it is the support email
  (`escapeHtml`); `GET .../issue` never returns it.
- 2026-10-21 (backend): fixed a bug found by the cancel-window spec, not
  introduced by this work. `OrdersService.cancel` passes a populated order to
  `KonnectOrderService.processRefundRequest`, which used `order.establishmentId`
  / `merchantId` as ids: the wallet filter matched nothing, so `pendingBalance`
  was never reversed on a paid cancel, and the REFUND row stored whole objects.
  Both now go through `refObjectId`, which unwraps a populated `{ _id }`.
- 2026-10-21 (backend): cash collected at pickup gets no `paidAt`. The window
  applies to online payments only (`isPaidOnline` is false for cash), and a
  `paidAt` on cash orders would make the field mean two things.
- 2026-10-21 (backend): `paidAt`, `pickedUpAt` and `deliveredAt` were added to
  `ORDER_DETAIL_FIELDS` and to the order response DTO. `cancel()` reads the
  order through that projection, so without `paidAt` the gate refused every
  consumer cancel (mutation-checked); mobile needs all three for its windows.
- 2026-10-21 (backend): `EmailOptions` gained `replyTo` (sent as `reply_to` to
  Resend) for the consumer Reply-To. The admin services' hardcoded
  `support@foodwaste.com` fallbacks were moved to the new default too.
- 2026-10-21 (mobile review): photo types. `image/jpg` and `image/pjpeg`
  (Android pickers) and any upper-case label are normalised to `image/jpeg` when
  the photo is picked and again when the multipart part is built
  (`normalizePhotoMimeType`). HEIC is refused before upload with
  `photoErrors.type`, which now names JPEG, PNG and WebP: a declared
  `image/heic`/`heif`, or a typeless file named `.heic`/`.heif` (previously sent
  labelled JPEG and refused by the server after the whole upload). Rejected:
  converting HEIC on the phone; iOS `compatible` mode already transcodes, and
  the rest would need a native module.
- 2026-10-21 (mobile review): server refusals beat the phone's clock.
  `CANCEL_WINDOW_CLOSED` is also returned for an order past a cancellable
  status, so `orders.cancelErrorWindowClosed` now names both causes. After
  `CANCEL_WINDOW_CLOSED` (OrderDetails) and `ORDER_ISSUE_WINDOW_CLOSED` /
  `ORDER_ISSUE_NOT_ELIGIBLE` (report screen) the order and the issue lookup are
  invalidated, and the refusal is latched to the order object it was made
  against: React Query keeps the same object when a refetch changes nothing, so
  an unchanged order stays closed and a changed one is decided again by the
  shared rule. Invalidation alone did not cover clock skew: the refetched order
  is identical and the phone's clock would reopen the window. The closed report
  state shows the refusal's own copy. Rejected: a server clock offset from the
  response `timestamp` or `Date` header, which means changing `apiClient` for
  every request.
- 2026-10-21 (mobile review): the report lookup on OrderDetails runs while
  `issueMayExist`, so the "we received your report" card stays after the 24-hour
  window. `issueMayExist` is derived from the shared
  `checkOrderIssueEligibility` (eligible now, or refused only with
  `ORDER_ISSUE_WINDOW_CLOSED`) rather than a copy of its status lists, and it
  needed no change in `packages/shared`. Lists stay request-free: the section
  only mounts on OrderDetails. Known gap: an order that later becomes CANCELLED
  or REFUNDED stops showing the card, because the shared rule says no report can
  exist on those statuses; revisit if support starts moving reported orders to
  them.
- 2026-10-21 (mobile review): the report screen reads its reasons from
  `useOrderSupportState(order, { countdown: false })`, so they follow the clock
  (window close, focus) without a 15-second re-render of the form. A picked
  reason that drops out of the list is cleared during render (React's pattern
  for state that follows other values) and a translated line says so; submit
  re-checks `checkOrderIssueEligibility` with a fresh time and, if it now
  refuses, re-reads the clock instead of sending.
- 2026-10-21 (mobile review): cancel sends at most one request: the button is
  disabled while the mutation is pending, and an in-flight ref covers two
  confirmations or a second tap accepted before that re-render. The ref is
  released in `onSettled`, so a failed cancel can be retried.
- 2026-10-21 (mobile review): the report upload has its own 60 s timeout
  (`ORDER_ISSUE_UPLOAD_TIMEOUT_MS`); the client default is 10 s. A request that
  got no response is marked `isNetworkFailure` in `ordersService`'s error
  handler (additive; nothing else reads it) and maps to the new
  `orderIssue.errors.network` copy with the existing "Try again" button. The
  generic copy no longer tells the user to check their connection.
- 2026-10-21 (mobile review): error-code parity. `ORDER_ISSUE_ERROR_CODES` and
  `ORDER_CANCEL_ERROR_CODES` moved to `packages/shared` as frozen const tuples;
  the mobile maps are `Record<code, key>` so a code added there does not compile
  in the app until it has copy; `checkOrderIssueEligibility`'s refusal code type
  is drawn from the tuple with `Extract`; the backend's
  `order-issues/__tests__/error-code-parity.spec.ts` checks every shared code
  against the en / fr / ar catalogs (type annotation and runtime) and every
  catalog `ORDER_ISSUE_*` code against the shared list.
- 2026-10-21 (mobile review): `OrderSuccessModal` invalidates OrderDetails'
  entry through `orderDetailQueryKey`, not a literal key, covered by a test on
  the query cache.
- 2026-10-21 (backend review): `EmailService` sent `Idempotency-Key` inside the
  email payload's `headers` (a mail header), where Resend ignores it; Resend
  deduplicates only on the HTTP request header
  (https://resend.com/docs/dashboard/emails/idempotency-keys). It is now the
  HTTP header, one key per logical email: the caller's
  (`EmailOptions.idempotencyKey`) or a fresh uuid reused across that call's
  retries. 409 `invalid_idempotent_request` (key already used) counts as sent;
  409 `concurrent_idempotent_requests` is retried. The support mailer passes
  `support-case-<order-issues|refund-requests>-<id>`, so a send that went out
  but was not marked sent is not mailed twice when the lease expires.
- 2026-10-21 (backend review): the sweep reads a fresh clock for every claim
  (not the tick's start), stops claiming after a 2-minute budget
  (`SUPPORT_EMAIL_SWEEP_BUDGET_MS`), and abandons one send after 60 s
  (`SUPPORT_EMAIL_SEND_TIMEOUT_MS`) as a failed attempt. Lease 4 min, cron lock
  5 min, so a claim cannot outlive the lock that took it.
- 2026-10-21 (backend review): every case is isolated: claim, send, mark-sent
  and the failure bookkeeping each catch their own errors, so one bad case
  (orphan order, DB blip) never stops the rest of the tick. A mark-sent failure
  after a successful send counts as sent (the idempotency key covers the retry).
- 2026-10-21 (backend review): reverses the earlier "cases with no
  `supportEmailAttempts` are never mailed". Those cases include the ones the
  previous version opened during the deploy window, which support must hear
  about. Now a case with no attempts field is mailed only when created from
  `SUPPORT_OUTBOX_LAUNCH` (2026-10-21T00:00:00Z); older ones still never are.
  `explain` confirms both collections use `supportEmailSentAt_1_createdAt_1`.
- 2026-10-21 (backend review): the support email sets Reply-To to the consumer
  only for a valid address (`isEmail`) on an account that is not `DELETED` or
  `ANONYMIZED`; a closed account also hides the phone. Without Reply-To the
  footer says not to reply. A failed signed-URL link still sends, naming the
  stored path.
- 2026-10-21 (backend review): check order is ownership, eligibility,
  description, photo required, photo decodable, then duplicate. The photo is
  processed before the duplicate check so an invalid photo is answered as such
  whatever else is true. Multer errors are mapped by HTTP status, not message
  text: 413 -> `PAYLOAD_TOO_LARGE`, 400 -> `ORDER_ISSUE_PHOTO_INVALID`
  (`OrderIssueUploadInterceptor`).
- 2026-10-21 (backend review): privacy. Export adds
  `applicationData.orderIssues` (order number, reason, status, description,
  hadPhoto, reportedAt). Erasure runs for every deletion type (privacy route and
  `admin.user.deleted`, both in-process and RabbitMQ): it deletes the photos
  from the private bucket (keeping a path whose delete failed, so a re-run
  finishes it), clears the description and stamps `consumerDataErasedAt`. The
  row and `consumerId` stay: the report is part of the order's support record.
  Not undone by an admin restore.
- 2026-10-21 (backend review): `SupabaseStorageService` checks at bootstrap that
  the private bucket exists and is not public, and logs an error if not. It
  never blocks startup: reports without photos still work.
- 2026-10-21 (backend review): admin cancel and admin refund write
  `merchant_cancel` cases and emit nothing; the sweep mails them within 5
  minutes. The README said otherwise and was corrected; a test covers it.
- 2026-10-21 (backend review): found, not fixed (out of scope, needs the owner):
  `OrdersService.ACCOUNT_CLOSURE_CANCELLABLE` omits `RESERVED` (a paid pickup
  order after the webhook) and `DRIVER_ASSIGNED`, so closing an account leaves
  those orders alive with no refund case. Account-closure cases use reason
  `merchant_cancel`, which the email labels "Cancelled by the store or the TFTW
  team"; the cancellation-reason row shows the real reason.
- 2026-10-21 (backend review): the review finding that `'in_review'` fixtures
  are invalid was wrong: it is `OrderIssueStatus.IN_REVIEW` in
  `packages/shared/src/enums/order-issue.enum.ts`.
- 2026-10-21 (lead, review 2 corrections - the entries above stay as written):
  - Correction to "Both now go through `refObjectId`": that helper existed only
    in the uncommitted tree and was replaced before any commit. The reversal and
    the pickup move read `establishmentId`, `merchantId` and the amount from the
    SALE wallet transaction (`saleFor`), never from the order. Proven by
    `refund-wallet-reversal.integration.spec.ts` (29 tests, 16 mutations red).
  - Correction to the mobile "Known gap" (card lost on CANCELLED / REFUNDED):
    closed. `orderSupport.ts` always looks a report up for those two statuses
    (12 tests red without it).
  - Correction to "Lease 4 min, cron lock 5 min, so a claim cannot outlive the
    lock": false. A tick claims for up to 2 minutes, so a late claim's lease can
    run to minute 6, past the lock. Behaviour is still safe: the lease, not the
    lock, is what stops a second send of a claimed case.
  - Correction to "Mobile refuses oversize files before upload, so the 413 is
    only reached by a client that skips that check": false. A picker asset with
    no `fileSize` is sent unchecked; mobile review 2 handles the 413.
  - Correction to "73 tests" (Constraints): `order-issue.utils.spec.ts` has 77.
  - Correction to "the cancellation-reason row shows the real reason" for
    account closure: when a consumer deletes their own account the listener
    writes "Account deleted by admin: ...", so both rows blame the store or
    admin. Support-internal wording only; recorded as not fixed.
  - Cancel window by ownership, not role: the consumer rules (30-minute window,
    hour before pickup) and the `consumer_cancel` refund reason now apply to
    whoever placed the order, unless they act as admin, moderator or merchant.
    Before, a customer whose account role was driver or location manager skipped
    the window and got a `merchant_cancel` case. cancel-window spec, 4 new
    tests; both role-based mutants red.
  - Delivered orders: a delivery order carries only `deliveredAt` (the driver
    flow writes nothing else), so new tests report one through the real service
    and read `paidAt` / `pickedUpAt` / `deliveredAt` through the real
    `findById`. Dropping any of them from either projection fails a test.
- 2026-10-21 (mobile review 2): the report screen sends one request at a time.
  `isSending` disables the button only from the next render, so two taps in one
  frame both passed it and sent two uploads (the second answered
  `ORDER_ISSUE_ALREADY_REPORTED` instead of the thank-you). A `sendInFlight`
  ref, set before `sendReport` and released in `onSettled`, guards it the way
  `cancelInFlight` guards cancel; a failure can still be retried.
- 2026-10-21 (mobile review 2): API-wide report refusals get their own copy:
  `PAYLOAD_TOO_LARGE` (413), `TOO_MANY_REQUESTS` (429, the 5-per-10-minutes
  throttle) and `FILE_UPLOAD_FAILED` (retryable; nothing was saved). Matched by
  code first, then by HTTP status, because a 413 or 429 from a proxy carries no
  JSON code; `ordersService` now keeps `httpStatus` on the errors it rethrows.
  `ACCESS_DENIED` and `ORDER_NOT_FOUND` stay generic: the screen loads the order
  through the same ownership and existence checks first and shows its own load
  error, so the POST only meets them if the order vanished in between.
- 2026-10-21 (mobile review 2): a photo whose picker asset has no `fileSize` is
  still sent, not refused. Refusing it would block legitimate photos (some
  Android providers omit the size), the app has no native file-stat module to
  re-check it, and the picker already resizes to 1600 px at quality 0.8, so a
  real photo stays far below the limit. If one does not, the 413 now says "too
  large, choose another photo". Alternatives rejected: refuse unknown sizes
  (blocks real users); add a file-system module only for this (new native
  dependency for a path the resize already makes rare).
- 2026-10-21 (mobile review 2): these API-wide codes live in the app
  (`ORDER_ISSUE_API_ERRORS`, `CANCEL_NOT_CANCELLABLE_CODES`), not in
  `@foodwaste/shared`, because shared and backend were off-limits this round.
  `orderIssueErrors.test.ts` reads the backend `en` catalog source and fails if
  any of them is not declared there. That is a declaration check, weaker than
  the shared-tuple parity spec; moving them to shared tuples is the better home
  when that package is open again.
- 2026-10-21 (mobile review 2): cancel errors say what happened.
  `ORDER_NOT_CANCELLABLE`, `ORDER_OUT_FOR_DELIVERY`,
  `CANCELLATION_WINDOW_CLOSED`, `CONFLICT` or a bare 409 (a lost claim race)
  show "can no longer be cancelled"; "check your connection" is reserved for a
  real transport failure; anything else gets a generic copy that no longer
  blames the connection. Every refusal latches the button off for that order
  data (previously only `CANCEL_WINDOW_CLOSED`); a timeout does not, because the
  window may still be open. The order and the list are refetched after every
  error, so a timed-out cancel that did go through shows as cancelled.
- 2026-10-21 (mobile review 2): `navigation/__tests__/OrdersStack.test.tsx`
  renders the real `OrdersStack` in a `NavigationContainer` (stand-in screens,
  pass-through `ProtectedRoute`) and walks OrdersList -> OrderDetails ->
  ReportProblem, asserting the report screen receives the order id. Removing the
  `ReportProblem` `Stack.Screen` (which still compiles) fails it.
- 2026-10-22 (owner): the account row is never deleted (status `DELETED` /
  `ANONYMIZED`); only the report's photo and text are erased. So "erasure" in
  the gaps below means the report data, not the user.
- 2026-10-22 (owner, gap 1): the support outbox never gives up. The 5-attempt
  cap is gone; a failed send waits `supportEmailRetryDelayMs` (5 min doubling,
  capped at 6 h) from its claim, stored as `supportEmailNextAttemptAt`. One
  error log and one Sentry message (fingerprint `support-email-outbox-stuck`) at
  the 3rd failed attempt. Documents without the new field fall back to the
  lease, so cases the old version stopped are mailed again. Rejected: raising
  the cap (still gives up, only later); alerting on every failure (noise during
  an outage).
- 2026-10-22 (owner, gap 3): orphan photos. Rejected: listing the bucket and
  diffing against reports (the bucket API pages through every object, and an
  in-flight upload looks like an orphan). Chosen: an intent ledger
  (`private_upload_intents`, unique path, written before the upload, settled
  after the report insert) and an hourly sweep that deletes intents older than
  15 min whose path no report references. The same sweep re-erases reports of
  accounts closed in the last 30 days, which also closes the "failed photo
  delete never retried" gap. `complete_deletion` now erases before deleting the
  user (a failure is retryable instead of a 500 after commit); a report stored
  by an already closed account is erased at once.
- 2026-10-22 (owner): never trust the phone clock. Countdowns and button
  visibility use server time (mobile, see its own entry); the backend already
  decides every window with its own clock.
- 2026-10-22 (owner): the payment flow. Konnect's status is only `completed` or
  `pending` (a declined card stays `pending`), so slow or unreachable is never
  read as failed:
  - `POST /orders/:id/payment/check` (consumer, own order, 30/min): asks Konnect
    now. Completed: confirmed through the webhook path (idempotent with webhook
    and reconciliation). Not completed and the app reports Konnect's fail page
    (`outcome: 'failed'`): closed, stock released, a sold-out offer reopened.
    Not completed with no outcome, or Konnect unreachable: nothing changes.
  - `UnpaidOrderService.close` is the one way an unpaid order closes (payment
    expiry and the check share it): claim on `PENDING_PAYMENT` and not paid,
    then attempts and stock, in one transaction.
  - `OrdersService.updateExpiredOrders` no longer expires `PENDING_PAYMENT`:
    before, it could close an order whose payment was in flight without asking
    Konnect.
  - Payment window default 10 minutes (was 15), owner's 5-10 minute range.
  - `paidAt` stays the moment the payment is verified, and the 30-minute cancel
    window starts there (owner: "payment verified successfully, start the
    30-minute cancellation window"). This retires the last known gap below: a
    late confirmation opening a fresh window is the intended rule.
  - A payment completing after its order was closed keeps the existing late path
    (anomalous attempt + refund case), never resurrection.
  - One-click saved payment: future feature, needs Konnect's docs, not started.
- 2026-10-22 (correction, adversarial review): "the account row is never
  deleted" (the owner's statement, recorded above as fact) is false in the code.
  The row is removed by `complete_deletion` (`privacy-compliance.service.ts`,
  `findByIdAndDelete`, any signed-in user on their own account), admin hard
  delete (`user-management.service.ts`), and the nightly archive, which moves
  DELETED users older than 30 days into `archive_data` and deletes them from
  `users`. `UsersService.hardDelete` has no caller but the deprecated
  `remove()`. Orders, payments and refunds are never deleted by an account
  deletion, so these paths leave them pointing at a user that is gone. Owner
  decision the same day: never remove a user row; close and anonymise instead
  (separate change, next).
- 2026-10-22 (adversarial review, 4 lenses): what was fixed and why.
  - The sweep starts from the reports, not the users: a sweep keyed on users
    could never reach a report whose author's row is gone. A missing author
    counts as closed, there is no 30-day limit any more (an account closed
    longer ago is erased too), and a photo kept after an erasure is retried by
    itself. New index `{ consumerDataErasedAt: 1, consumerId: 1 }`. Rejected:
    refusing `complete_deletion` while a photo is kept (unnecessary once the
    sweep reaches it without the row).
  - `OrdersService.updateExpiredOrders` no longer expiring `PENDING_PAYMENT`
    removed its backstop. Three cases could then hold food forever: Konnect
    refusing every call for a reference (4xx, keys missing), a completed payment
    for the wrong amount (attempt `anomalous`, refund case open, order left
    waiting), and a completed payment with no matching attempt. Fixed: the
    wrong-amount order is closed (`payment_amount_mismatch`), since its money is
    already tracked by the refund case. The other two are never auto-closed,
    because a payment that later completes on a closed order would only be
    caught by a webhook (reconciliation reads `PENDING_PAYMENT` orders and
    `pending` attempts). Instead: `paymentCheckedAt` rotates them to the back of
    the 50-order batch (no starvation), and the first failed check after the
    order's `expiresAt` raises one Sentry alert
    (`payment-unresolved-past-expiry`) for a person to settle.
  - The payment window is clamped to the order's `expiresAt`
    (`paymentExpiresAtFor`): with `KONNECT_PAYMENT_TIMEOUT_MINUTES` above 30 a
    late order could be confirmed after its expiry and closed as uncollected.
    The default lives in `payments/constants/payment-timeout.constant.ts`, used
    by both the service and the env validation, and a spec asserts they agree.
  - The expiry run isolates each order (one failing close no longer skips the
    rest), and the check route answers normally when a settlement write fails
    (it re-reads the order; the phone checks again).
  - Outbox: the alert is stamped (`supportEmailAlertedAt`) and fires from
    attempt 3 on, once, so a 3rd try that died mid-send or a legacy case at 5
    still alerts. A case whose report or order is gone is set aside
    (`supportEmailNotSendable`) with its own alert instead of retrying every 6 h
    behind a misleading "check the email provider" message.
  - Not changed, recorded: the check route is `@Roles(CONSUMER)` like
    `retry-payment`, so a customer whose role changed (driver) cannot use
    either; admin cancels still emit no refund-case event (sweep within 5 min);
    `anomalous_payment` refund cases are not mailed to support.
- 2026-10-25 (review-followups): `error-code-parity.spec.ts` moved to
  `common/errors/__tests__/shared-error-codes.spec.ts` and now checks every
  shared client code list; the report API codes and not-cancellable codes moved
  to `packages/shared` (`ORDER_ISSUE_API_ERROR_CODES`,
  `ORDER_NOT_CANCELLABLE_CODES`). See
  `.claude/work/review-followups-2026-10.md`.

## Open questions

- Non-blocking: should support be able to change a report's status from the
  admin web? Today the channel is the email.
- Non-blocking: Konnect pre-authorisation - needs Konnect's docs before any
  decision.
- Blocking for the cash promise in the Terms: the Terms (2.6) say a cash
  customer may cancel up to one hour before the pickup window (pickup) or before
  dispatch (delivery). The API allows it, but no app button exists, and the
  one-hour rule applies only to RESERVED: a cash pickup order the shop moved to
  CONFIRMED or READY_FOR_PICKUP has no time check. Add a cash cancel button with
  that rule, or change the Terms.
- Non-blocking, owner: "Shop closed" is reportable from the moment a pickup
  order is reserved, not from the pickup slot, and the one-report-per-order
  index means an early "shop closed" report blocks a later food-safety report on
  the same order. Decide: open "shop closed" only from the slot start, and / or
  allow one report per reason.
- Non-blocking, owner: a delivery order that never arrives (CONFIRMED with no
  driver, DRIVER_ASSIGNED, OUT_FOR_DELIVERY, EXPIRED) has no consumer report
  path.
- Non-blocking, owner (pre-existing): account closure does not cancel RESERVED
  (includes paid pickups) or DRIVER_ASSIGNED orders, so those stay alive with no
  refund case.
- Non-blocking: `anomalous_payment` refund cases notify nobody (warning log and
  admin order detail only).
- Known gaps listed here on 2026-10-21 were resolved on 2026-10-22 (see
  Decisions): the outbox no longer gives up; failed photo deletes, reports
  stored during an erasure and erasures that threw are finished by the hourly
  sweep; orphan photos are swept through upload intents; the phone clock is no
  longer trusted; `paidAt` opening the window at verification is the owner's
  rule.
- Resolved 2026-10-22 (was blocking): user rows are no longer removed by
  `complete_deletion`, admin hard delete or the 30-day archive purge; all three
  close and anonymise. Tracked in
  `.claude/work/account-closure-anonymisation.md`.

## Status note (2026-11-12)

Merged (`52d4864b` and follow-ups). The four lenses ran 2026-10-22 (Decisions);
the "second review running" line was never updated after that run. Open product
items are carried in `open-work-2026-11-12.md`.
