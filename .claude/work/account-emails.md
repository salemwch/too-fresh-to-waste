---
status: done
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/backend
  test:db:local <the account-email specs>
---

## Intent

The owner asked (2026-12-07, `close-open-work.md`) for the account emails that
were never built: a welcome email, and the security notices for a password
change, a locked account, a closed account (deletion requested) and a restored
one. Each tells the account's owner what happened, when (Tunis time), and what
to do if it was not them. Two-step on / off is already sent
(`EmailService.sendMfaChangedEmail`) and is the model for the security ones.

## Constraints

- One sender per email in `email/email.service.ts`, a React template beside the
  others, copy in `emailMessages` en / fr / ar, a plain-text part
  (`plainTextEmail`), as every existing email.
- Never to a disabled account (`MAILABLE_STATUSES`), except the closure and
  restore notices, which are about that state.
- No code, token, secret or IP address in any email. Recovery path by account
  kind as the two-step email does it (`mfaRecoveryFor`): a local account resets
  its password, a Google / Facebook / Apple one secures its provider.
- At most once per event (a compare-and-set stamp where a retry or a second
  replica could send twice), and a failed send never fails the action itself
  (the password is still changed, the account still closed).
- Tested over HTTP against a real MongoDB, red on the current code, the send
  captured at the `EmailService` boundary.

## Triggers (read in the code, 2026-12-07)

| Email            | Sent when                                                                                            | Code                                                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Welcome          | the account becomes usable: email verified (local), or created verified by Google / Facebook / Apple | `AuthService.verifyEmailByToken`; the social sign-up paths (`google-auth.service.ts` and the others). `sendWelcomeEmail` exists and nothing calls it |
| Password changed | a password is changed, reset by link, or first set on a social account                               | `UsersService.updatePassword` (`user.service.ts:1057`), `AuthService.resetPassword` (`auth.service.ts:1003`)                                         |
| Account closed   | the owner closes the account (restorable for 30 days)                                                | `UsersService.softDelete` (`user.service.ts:1523`)                                                                                                   |
| Account restored | an administrator or the owner restores it                                                            | `UsersService.restore` (`user.service.ts:1736`)                                                                                                      |
| Account locked   | open question below                                                                                  | -                                                                                                                                                    |

## Tasks & Acceptance

- [x] Welcome: once per account (stamp `welcomeEmailSentAt`), en / fr / ar; not
      for an account an admin creates (staff). Done 2026-12-07: claimed by
      compare-and-set (`UsersService.claimWelcomeEmail`) where a consumer
      becomes usable: email verified (`verifyEmailByToken`), Google sign-up and
      Google recovery of a pending account. Facebook and Apple have no sign-up
      path. Consumers only (Decisions).
- [x] Password changed: change and reset; the time, and the recovery path for
      the account kind. Done 2026-12-07: `UsersService.updatePassword` publishes
      `user.password_changed`; no route sets a first password on a social
      account, so there is no third path.
- [x] Account closed: the date it can be restored until, how to restore. Done
      2026-12-07: restore is admin-only, so the email says to write to support
      before the end of the last whole day of the window.
- [x] Account restored: who restored it is not named; how to secure it.
- [x] Account locked: owner answer (2026-12-07), the re-authentication lock
      only, once per lock (the wrong password that takes slot 10).
- [x] `close-open-work.md` item ticked.

## Decisions

- 2026-12-07, owner: the locked email is for the re-authentication lock only.
  The sign-in limit (`LOGIN_TEMPORARILY_BLOCKED`) sends none: anyone can trip it
  for any address.
- 2026-12-07: one template under every security notice. The two-step email's
  body moved to `SecurityNoticeEmail` (`MfaChangedEmail` wraps it; its 218 email
  cases pass unchanged); password changed, restored and re-auth locked are a
  subject / preview / body over it, so they share its greeting, time, "signed
  out" and "was this not you" lines in three languages. The closure email is its
  own (`AccountClosedEmail`): its way back is support, not a reset.
- 2026-12-07: password, closure and restore are sent by `AccountEmailsListener`
  (auth) on the events `UsersService` publishes, not by a new `UsersService`
  dependency (every TestingModule that builds it would change). The lock is sent
  by `ReauthenticationService`, which gained `EmailService`; every spec that
  builds it already provides one. Sending, the status rule and logging live once
  in `auth/utils/account-emails.ts`; `MAILABLE_STATUSES` moved to
  `auth/constants/mailable-statuses.constant.ts`.
- 2026-12-07: the welcome goes to consumers only: its copy is a shopper's
  (offers, meals at up to 70% off). A merchant welcome needs its own copy (open
  question). An admin closing an account sends the same closure email as the
  owner closing it; it does not say who closed it.
- 2026-12-07, tests: `auth/__tests__/account-emails.integration.spec.ts` (23
  cases, real MongoDB, real listener bound by `@OnEvent`, real EmailService),
  four welcome cases over HTTP in `role-assignment.integration.spec.ts`, three
  lock cases in `reauthentication.service.spec.ts`. Mutants caught: the lock at
  slot 9, the password event renamed, the welcome without its compare-and-set,
  each welcome call site removed.

## Open questions

- Non-blocking: a welcome for merchants, with copy about their dashboard and
  first bag. Not built; the owner decides whether it is wanted.

- Blocking for the locked email only: what "account locked" means. Nothing
  writes `accountLockedUntil` (read in `auth.service.ts:543`, `:672` and
  `google-auth.service.ts:551`; legacy). Two locks exist:
  1. Re-authentication lock (`REAUTH_TEMPORARILY_LOCKED`): ten wrong passwords
     on the account in 15 minutes, by someone already signed in to it (delete
     account, sign out devices, turn two-step on). A strong sign a session was
     taken. Recommended: email this one, once per lock.
  2. Sign-in limit (`LOGIN_TEMPORARILY_BLOCKED`): ten failures for one address
     from one IP. Anyone can cause it for any address, so an email each time is
     a way to flood someone's inbox; if wanted, at most once a day.
