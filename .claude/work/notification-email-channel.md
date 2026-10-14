---
status: done
scope: backend
gate: >-
  pnpm --filter @foodwaste/backend check:ts; backend unit suite; backend test:db
  (real MongoDB); GitHub `ci` gate; adversarial review
  (.claude/rules/adversarial-review.md)
---

# Notification emails reach the real recipient

## Intent

Emails sent through `NotificationService` (`type: 'email'`) never reached a
person. Found while fixing durable deadlines (that spec, Decision 9). Make every
such email go to the user's real address, under rules that respect account
state, and make the trigger chain fail at compile time instead of at runtime.

## What was wrong (verified in code, 2026-10-14)

1. `EmailNotificationService.getEmailAddress` returned `user_<id>@example.com`,
   a placeholder. Every email went through Resend to a fake address.
2. Several callers passed triggers that are not `NotificationTrigger` values
   (`establishment_status_changed`, `user_status_<status>`,
   `user_status_<status>_critical`, `admin_broadcast`).
   `ISendNotificationRequest.trigger` was a plain `string`, so the compiler
   allowed it, and `Notification.trigger` has `enum: NotificationTrigger`, so
   the record failed validation. The error was logged, but nothing was sent or
   retried, for every channel (the record is saved before dispatch).
3. establishment-management's owner guard required `ownerId._id` to be a string,
   and no caller populated the owner, so approval, rejection and status-change
   emails returned before sending.
4. Admin broadcast selected users with `{ isActive: true }`. The User schema has
   no top-level `isActive` (state is `status`), and Mongoose 8 keeps unknown
   paths in filters (`strictQuery` false), so it matched no one.
5. Voting passed `ADMIN_NOTIFICATION_EMAILS` entries as `target.userId`.

## Constraints

- Real MongoDB integration tests (feedback_real_mongodb_tests). Stubbed only:
  the Resend HTTP client, the push and SMS providers, the template service, the
  Bull queue (jobs captured and run through the real processor), and unrelated
  admin collaborators (audit, event bus).
- Auth emails keep their own rule (`MAILABLE_STATUSES` in `auth.service.ts`);
  this change does not touch `EmailService`.
- No raw secrets; Resend key handling unchanged.

## Tasks & Acceptance

- [x] `getEmailAddress` reads the user's email from MongoDB (trimmed); no user,
      no valid email, or a `DELETED` / `ANONYMIZED` account means no send.
- [x] `target.email` for configured staff addresses (voting); a user target
      always goes through the account, so a literal cannot bypass the rule.
- [x] `ISendNotificationRequest.trigger` is `NotificationTrigger`; missing
      values added; every caller compiles against the enum.
- [x] User-status triggers from exhaustive `UserStatus -> trigger` maps.
- [x] Owner lookup in establishment-management (`loadOwner`); the owner's
      address is not logged.
- [x] Broadcast selects `status: ACTIVE`; its body is a validated DTO.
- [x] Internal admin notes never reach the user (email body, notification data,
      template variables). They stay in the audit log.
- [x] HTML body escapes title and body; only http(s) links and images.
- [x] Queued jobs: failures a retry cannot change complete instead of retrying
      (`PERMANENT_NOTIFICATION_FAILURES`); a malformed user id is refused before
      any read; retries carry a stable Resend `Idempotency-Key`.
- [x] Account notices are not blocked by channel opt-out.
- [x] Integration spec
      `notifications/__tests__/email-recipient.integration.spec.ts` (39 cases),
      DTO spec, processor spec. Every fix mutation-checked.
- [x] Gates, PR #123, CI green, merged as fe7ca43c; live 2026-10-14 11:52 UTC,
      liveness reports that commit, no errors after start.

## Decisions

1. **2026-10-14 - Account notices go to every account except DELETED and
   ANONYMIZED.** A "your account was suspended" email must reach a suspended
   user, so the auth rule (ACTIVE and PENDING only) is the wrong rule here.
   Deleted and anonymised accounts no longer belong to a reachable person, and
   mailing them would be a privacy failure. Rejected: reusing
   `MAILABLE_STATUSES` (blocks the suspension notice); no status rule at all
   (mails anonymised records).
2. **2026-10-14 - The trigger is typed, not checked by a test.** A typed field
   turns the chain "trigger -> schema enum" into a compile error, which is
   stronger than a source scan and costs nothing at runtime.
3. **2026-10-14 - Account notices bypass channel preferences**
   (`ACCOUNT_NOTICE_TRIGGERS`: security alert, establishment approved / rejected
   / status changed / trial ending / trial ended, user status). They are
   transactional; someone who turned email off must still learn that their
   account was suspended. Marketing and order updates keep following the
   preferences. Rejected: honouring opt-out for everything (a suspended user
   never learns why), and a per-notification override flag (callers would forget
   it).
4. **2026-10-14 - Idempotency is per queued job.** Resend's `Idempotency-Key`
   HTTP header (24 h, same payload returns the original email,
   https://resend.com/docs/dashboard/emails/idempotency-keys) carries
   `notification-job/<job id>`, the same on every retry. The old code put a
   fresh UUID inside the email's own headers, which Resend does not read. Inline
   sends carry none: they are never retried.
5. **2026-10-14 - Permanent failures are named constants.** Blocked by
   preferences, no email recipient, no device token, invalid target. The
   processor completes these jobs; everything else still throws for Bull to
   retry. Rejected: string comparison at each site (it is how the first one was
   written, and the second one was missed).

## Follow-ups (found by the review, not fixed here)

- **Locale.** Every notification email is English, LTR, with no `lang`/`dir`. fr
  and ar users get English. Needs the user's language on the account and
  localised copy.
- **Broadcast fan-out is unbounded.** `sendBroadcast` loads every matching user
  and sends all requests concurrently inside one HTTP request. Should move to
  the queue in batches before the user base grows. `targetSegment: 'all'` also
  includes admin and moderator accounts.
- **Trial emails ignore establishment and owner state.** The trial-expiry scan
  does not filter by establishment status, so a PENDING or REJECTED
  establishment still on `trial` past `trialEndsAt` gets "trial has ended", and
  a BLOCKED or SUSPENDED owner still gets trial emails.
- **`previousStatus` in the establishment status-change data** is read after the
  save, so it holds the new status.
- **No dedupe across separate jobs.** A redelivered RabbitMQ trial message
  enqueues a second job with its own id. The trial scanner's own
  `trialExpiringNotifiedAt` guard limits it; a job id derived from the event
  would close it.

## Open questions

None blocking.
