# Order issues module

A consumer reports a problem with one of their orders, and support hears about
it by email. The same mailer also tells support about every refund it has to
process by hand (`consumer_cancel` / `merchant_cancel` refund cases).

The rules are owned by
[`.claude/work/order-issue-reports.md`](../../../../.claude/work/order-issue-reports.md)
("Issue report", "Support email"). This file says where they live in code.

## Routes

| Route (consumer)              | Service                           | Notes                                                       |
| ----------------------------- | --------------------------------- | ----------------------------------------------------------- |
| `POST orders/:orderId/issues` | `OrderIssuesService.create`       | multipart: `reason`, `description?`, `photo?`; 5 per 10 min |
| `GET orders/:orderId/issue`   | `OrderIssuesService.findForOrder` | the report (`id`, `reason`, `status`, `createdAt`) or null  |

Checks on `create`, in order, all before any upload: owned order (404
`ORDER_NOT_FOUND`, 403 `ACCESS_DENIED`, as on the other order routes),
`checkOrderIssueEligibility` from `@foodwaste/shared`
(`ORDER_ISSUE_NOT_ELIGIBLE` / `ORDER_ISSUE_WINDOW_CLOSED`), description for
`OTHER` (`ORDER_ISSUE_DESCRIPTION_REQUIRED`), photo required for the food
reasons (`ORDER_ISSUE_PHOTO_REQUIRED`), photo decodable
(`ORDER_ISSUE_PHOTO_INVALID`), and only then one report per order (409
`ORDER_ISSUE_ALREADY_REPORTED`). So an invalid photo on an order already
reported answers the photo error.

**One per order is guaranteed by the unique index on `orderId`**, not by the
pre-check: two racing submissions both pass it, the loser's insert fails with
E11000, it gets the same 409, and its uploaded photo is deleted.

Multipart refusals (`OrderIssueUploadInterceptor`) are translated codes, never
multer's text: over 8 MB is 413 `PAYLOAD_TOO_LARGE`; a second file, a file under
another field name, or a malformed body is 400 `ORDER_ISSUE_PHOTO_INVALID`.

## Photo

`order-issue-photo.util.ts`: JPEG / PNG / WebP only (SVG and GIF refused),
decoded by sharp with a pixel cap (50 MP, so a decompression bomb is refused),
auto-rotated, resized inside 1600 px, written as WebP with metadata (EXIF, GPS,
ICC, orientation) stripped. Any failure is 400 `ORDER_ISSUE_PHOTO_INVALID`.

Stored at `order-issues/<orderId>/<uuid>.webp` in the **private** bucket
`SUPABASE_PRIVATE_BUCKET` (default `private-uploads`). Only the path is kept;
support gets a signed link valid 7 days, built when the email is sent (if it
cannot be built, the email still goes out and says the link is unavailable). At
startup `SupabaseStorageService.verifyPrivateBucket` logs an error when the
bucket is missing or public (never fatal; skipped when Supabase is not
configured).

## Support email (outbox)

`SupportCaseMailerService` sends to `SUPPORT_EMAIL`, Reply-To the consumer when
a reply can reach them. A deleted or anonymised account, or an invalid address,
gets no Reply-To, and the email says the consumer's address is unavailable.
State lives on the documents themselves (`order_issues`, `refund_requests`):
`supportEmailSentAt`, `supportEmailAttempts`, `supportEmailLastAttemptAt`,
`supportEmailNextAttemptAt`.

- A send first **claims** the document atomically (attempts +1, last attempt
  now, next attempt now + 4 min lease), so the immediate send and the sweep
  never both mail the same case, and a claim that crashed is retried after the
  lease.
- A failed send is retried, never given up: the next attempt waits
  `supportEmailRetryDelayMs(attempts)` from the claim (5 min, doubling, capped
  at 6 h). From the 3rd failed attempt on, the first failure that stamps
  `supportEmailAlertedAt` logs one error and sends one Sentry message with
  fingerprint `support-email-outbox-stuck` (so a 3rd try that died mid-send, or
  a case the old version stopped at 5, still alerts once); the case keeps
  retrying. A document with no `supportEmailNextAttemptAt` (written before it
  existed) falls back to the lease on `supportEmailLastAttemptAt`, so cases the
  old version stopped at 5 attempts are mailed again.
- A case that can never be mailed (its report or order no longer exists) is set
  aside: `supportEmailNotSendable` holds the reason, the sweep stops trying it,
  and one Sentry message goes out with fingerprint `support-email-not-sendable`.
- Immediate: right after a report is created, and on the in-process event
  `refund-case.opened`, which `OrdersService` emits after a consumer cancel, a
  merchant cancel or an account-closure cancel commits.
- **Admin cancels and admin refunds emit no event**
  (`admin/services/order-management.service.ts`). They open a `merchant_cancel`
  case, which the next sweep mails, within 5 minutes.
- Durable: `SupportEmailSweepTask` every 5 minutes
  (`CronSchedule.SUPPORT_EMAIL_SWEEP`, under `CronLockService.runExclusive`)
  picks up anything unsent whose next attempt is due. Each claim stamps its own
  time; a tick stops claiming after 2 minutes and a send is abandoned after 60
  s, so a tick ends inside the lease and the 5-minute cron lock.
- Each case has a stable provider idempotency key
  (`support-case-<order-issues|refund-requests>-<id>`, Resend's
  `Idempotency-Key` header): a send that went out but could not be marked sent
  is not mailed again by the retry.
- One case failing (claim, send, bookkeeping) is logged with its id; the others
  carry on.
- Refund cases with no `supportEmailAttempts` were written by the previous
  version. Those created from `SUPPORT_OUTBOX_LAUNCH` (2026-10-21, written
  during the deploy) are mailed; older ones never are.

The description is stored as typed and escaped where it is rendered: only this
email renders it, and `GET` never returns it.

## Privacy

`OrderIssuesPrivacyService`. The data export
(`PrivacyComplianceService.exportUserData`) lists the consumer's reports (order
number, reason, status, text, whether a photo was attached; no link). Account
deletion (`admin.user.deleted`, both transports) and every `processDataDeletion`
type delete the photos from the private bucket and clear the text; the row
stays, with `consumerDataErasedAt`. A photo the bucket refuses keeps its path,
and the hourly sweep retries it.

- A user row is never removed (2026-10-22,
  `.claude/work/account-closure-anonymisation.md`): closing keeps it, erasing
  anonymises it.
- `anonymization` and `complete_deletion` erase the reports **before** the
  account is anonymised, so an erasure that throws refuses the request while the
  account is still open. `soft_delete` erases after the account is closed; a
  failure there is logged and the hourly sweep finishes it.
- A report created by an account that is already closed is erased right after it
  is stored (`eraseIfConsumerClosed`).

## Photo upload intents and the hourly sweep

A photo is written to the bucket before its report is stored, so a crash or a
failed insert between the two would leave a personal photo nothing points at.
`private_upload_intents` closes that gap: the path is recorded before the upload
and settled once the report is stored (or the orphan deleted). A failed upload
keeps its intent, since a timeout may still have stored the object.

`PrivateUploadSweepTask` (hourly, `CronSchedule.PRIVATE_UPLOAD_SWEEP`, under
`CronLockService.runExclusive`), `OrderIssuesPrivacyService.sweep`:

1. Intents older than 15 min: a path a report references just drops the intent;
   otherwise the object is deleted, then the intent. A refused delete keeps the
   intent for the next run.
2. Report data whose author is closed (`DELETED`, `ANONYMIZED`) or missing from
   `users` is erased, with no time limit, and a photo the bucket refused after
   an erasure is retried. It starts from the reports
   (`{ consumerDataErasedAt: 1, consumerId: 1 }`), not from the users. Rows are
   no longer removed, but the code before 2026-10-22 removed some (complete
   deletion, admin hard delete, the 30-day archive purge) and the migration
   restores only those the archive kept.

Any failure in a run sends one Sentry message, fingerprint
`private-upload-sweep-failures`.
